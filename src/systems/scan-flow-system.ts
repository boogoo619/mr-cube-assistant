/**
 * ScanFlowSystem — 扫描阶段状态机（DESIGN §5）。
 *
 * 阶段：进入 → 首面 → 翻滚扫面×4 → 合法性校验 →（单面重扫兜底）→
 * 基准锁定（绿面朝前）→ 转场（交棒跟随阶段）。
 * 捕获全自动：连续 ~0.5s 稳定识别即捕获（快门音 + 点亮动效）。
 */

import { createSystem } from '@iwsdk/core';
import {
  type Cell,
  type Color,
  type FaceLetter,
  applyRotationToState,
  FACE_FRAME,
  STICKER_SLOTS,
  rotateVec,
  validateState,
} from '../lib/cube/model';
import {
  SCAN_ORIENTATIONS,
  captureMappingOf,
  orientationToShowAxis,
  standardFrameRotation,
  writeCapture,
  type CaptureMapping,
} from '../lib/cube/scan-path';
import { FACE_TEXT, SCAN_PROMPTS } from '../lib/follow/instructions';
import { cellsToString, stringToCells } from '../lib/solver/solver-core';
import { solverClient } from '../lib/solver/solver-client';
import {
  detection,
  flowPhase,
  rescanRequested,
  scanBaselineReady,
  scannedFaces,
  scanCompleted,
  solutionReady,
  solvingBusy,
} from '../app/state';
import { cubeView, hintPanel, placements } from './cube-system';
import {
  pauseViewfinder,
  resumeViewfinder,
  viewfinder,
} from './viewfinder-system';
import { Sfx } from '../app/sounds';
import { Ease, TweenManager } from '../app/tween';
import { debugLog, debugStats, guard } from '../app/debug';

type ScanState =
  | { k: 'await-first' }
  | { k: 'scan-next'; step: number }
  | { k: 'validating' }
  | {
      k: 'rescan';
      faceLetter: FaceLetter;
      centerColor: Color;
      mapping: CaptureMapping;
      orientIdx: number;
    }
  | { k: 'baseline' }
  | { k: 'transition' };

interface CapturedFace {
  center: Color;
  mapping: CaptureMapping;
  orientIdx: number;
}

const COLOR_TEXT: Record<Color, string> = {
  white: '白色',
  red: '红色',
  green: '绿色',
  yellow: '黄色',
  orange: '橙色',
  blue: '蓝色',
};

/** 校验失败原因 → 中文解释（HUD 粘性行与日志共用） */
const VALIDATE_REASON_TEXT: Record<string, string> = {
  'color-count': '颜色数量不对（某种颜色≠9个，常见：个别贴纸识别错色）',
  'corner-piece': '角块颜色组合不存在或重复（常见：某面平面内转了90°、个别贴纸错色）',
  'edge-piece': '棱块颜色组合不存在或重复（常见：某面平面内转了90°、个别贴纸错色）',
  'corner-twist': '角块朝向不合法（常见：某面平面内转了90°）',
  'edge-flip': '棱块朝向不合法（常见：某面平面内转了90°）',
  parity: '角/棱排列奇偶不一致（常见：两枚贴纸互换或错色）',
};

class ScanFlow {
  state: ScanState = { k: 'await-first' };
  cells: (Color | null)[] = new Array(54).fill(null);
  faces: CapturedFace[] = [];
  busy = false;
  lastActionSig: string | null = null;
  envHintCooldown = 0;
  transientPromptUntil = 0;
  rg: number | null = null;
  private tween = new TweenManager();

  begin(): void {
    this.state = { k: 'await-first' };
    this.cells = new Array(54).fill(null);
    this.faces = [];
    this.busy = false;
    this.rg = null;
    this.solution = null;
    this.lastActionSig = null;
    this.transientPromptUntil = 0;
    solutionReady.value = false;
    solvingBusy.value = false;
    scannedFaces.value = 0;
    scanBaselineReady.value = false;
    flowPhase.value = 'scanning';
    debugStats.validation = '未运行';
    // 关键：取消上一会话在飞的层转动/示范/庆祝并复位所有块。
    // 只 setAllGray 不够 —— 在飞转动随后落地会把块转到错误格位，
    // 之后 lightFace 按槽位点亮就会亮错位置（正面一半灰）。
    cubeView.hardReset();
    // 检测状态一并清零：避免任何路径下旧 stable 读数在新相机帧到来前被当成新面
    detection.value = {
      ok: false,
      colors: Array(9).fill(null),
      stable: false,
      stableColors: null,
      seen: false,
      tooDark: false,
      tooSmall: false,
      gridBox: null,
    };
    placements.set('scan', true);
    resumeViewfinder();
    viewfinder.setOpacity(1);
    this.setPrompt(SCAN_PROMPTS.welcome);
    debugLog('scan', '流程开始：等待首面');
  }

  private setPrompt(text: string): void {
    hintPanel.setText(text);
  }

  private transientPrompt(text: string, seconds: number, now: number): void {
    this.setPrompt(text);
    this.transientPromptUntil = now + seconds;
  }

  debugState(): string {
    const st = this.state;
    const centers = this.faces.map((f) => COLOR_TEXT[f.center][0]).join('');
    const phase =
      st.k === 'await-first'
        ? '等待首面'
        : st.k === 'scan-next'
          ? `扫描第${Math.min(this.faces.length + 1, 6)}/6面`
          : st.k === 'validating'
            ? '校验中'
            : st.k === 'rescan'
              ? `重扫${st.faceLetter}面`
              : st.k === 'baseline'
                ? '基准锁定(等绿面朝前)'
                : '转场';
    return `${phase}｜已扫${this.faces.length}/6${centers ? `[${centers}]` : ''}${this.busy ? '｜busy' : ''}`;
  }

  private statsTimer = 0;

  update(dt: number, now: number): void {
    this.tween.update(dt);
    // 状态串按 2Hz 刷新即可，避免逐帧分配字符串
    this.statsTimer += dt;
    if (this.statsTimer >= 0.5) {
      this.statsTimer = 0;
      debugStats.scan = this.debugState();
    }
    if (this.transientPromptUntil > 0 && now > this.transientPromptUntil) {
      this.transientPromptUntil = 0;
      this.restorePhasePrompt();
    }
    const det = detection.peek();
    switch (this.state.k) {
      case 'await-first':
        this.handleAwaitFirst(det, now);
        break;
      case 'scan-next':
        this.handleScanNext(det, now);
        break;
      case 'rescan':
        this.handleRescan(det, now);
        break;
      case 'baseline':
        this.handleBaseline(det, now);
        break;
      default:
        break;
    }
  }

  private restorePhasePrompt(): void {
    switch (this.state.k) {
      case 'await-first':
        this.setPrompt(SCAN_PROMPTS.welcome);
        break;
      case 'scan-next':
        this.setPrompt(SCAN_PROMPTS.rollPrompt(this.faces.length));
        break;
      case 'rescan':
        this.setPrompt(SCAN_PROMPTS.invalid(FACE_TEXT[this.state.faceLetter]));
        break;
      case 'baseline':
        this.setPrompt(SCAN_PROMPTS.baseline);
        break;
      default:
        break;
    }
  }

  private envHint(det: ReturnType<typeof detection.peek>, now: number): void {
    if (det.stable || this.transientPromptUntil > 0) return;
    if (now < this.envHintCooldown) return;
    if (det.tooDark) {
      this.transientPrompt(SCAN_PROMPTS.tooDark, 3, now);
      this.envHintCooldown = now + 5;
    } else if (det.tooSmall && det.seen) {
      this.transientPrompt(SCAN_PROMPTS.tooFar, 3, now);
      this.envHintCooldown = now + 5;
    }
  }

  private capturedCenters(): Set<Color> {
    return new Set(this.faces.map((f) => f.center));
  }

  private handleAwaitFirst(det: ReturnType<typeof detection.peek>, now: number): void {
    this.envHint(det, now);
    if (this.busy || !det.stable || !det.stableColors) return;
    this.capture(0, det.stableColors as Color[]);
  }

  private handleScanNext(det: ReturnType<typeof detection.peek>, now: number): void {
    this.envHint(det, now);
    const st = this.state;
    if (st.k !== 'scan-next') return;
    if (this.busy || !det.stable || !det.stableColors) return;
    const colors = det.stableColors as Color[];
    const sig = colors.join('');
    if (sig === this.lastActionSig) return;
    if (this.capturedCenters().has(colors[4])) {
      this.lastActionSig = sig;
      Sfx.play('error');
      cubeView.shake();
      this.transientPrompt(SCAN_PROMPTS.duplicate, 2.6, now);
      debugLog('scan', `重复面提醒：中心色=${colors[4]} 与已扫面重复，请翻到没扫过的面`);
      return;
    }
    this.lastActionSig = sig;
    this.capture(st.step, colors);
  }

  private capture(step: number, colors: Color[]): void {
    this.busy = true;
    // 记录本面颜色签名：首面采集后用户还举着同一面（尚未翻面）时，
    // scan-next 不得把这张「还在眼前的同一面」误判为重复面。
    this.lastActionSig = colors.join('');
    const orient = SCAN_ORIENTATIONS[step];
    const mapping = captureMappingOf(orient);
    writeCapture(this.cells, mapping, colors);
    this.faces.push({ center: colors[4], mapping, orientIdx: orient });
    scannedFaces.value = this.faces.length;
    Sfx.play('shutter');
    cubeView.lightFace(mapping.slotIndices, colors);

    debugLog(
      'scan',
      `捕获第 ${this.faces.length} 面 step=${step} center=${colors[4]} colors=${colors.map((c) => c[0]).join('')}`,
    );
    if (step === 0) {
      this.state = { k: 'scan-next', step: 1 };
      this.setPrompt(SCAN_PROMPTS.capturedFirst(1));
      window.setTimeout(() => {
        guard(
          'scan',
          () => {
            cubeView.startDemoLoop(SCAN_ORIENTATIONS[1]);
            this.busy = false;
            debugLog('scan', '首面完成，示范翻滚启动');
          },
          () => {
            this.busy = false;
          },
        );
      }, 650);
      return;
    }

    void cubeView.stopDemoLoop().then(() => {
      if (step >= 5) {
        this.state = { k: 'validating' };
        this.setPrompt(SCAN_PROMPTS.validating);
        debugLog('scan', '六面完成，开始校验');
        window.setTimeout(() => guard('scan', () => this.runValidation()), 150);
      } else {
        this.state = { k: 'scan-next', step: step + 1 };
        this.setPrompt(SCAN_PROMPTS.rollPrompt(this.faces.length));
        window.setTimeout(() => {
          guard(
            'scan',
            () => {
              cubeView.startDemoLoop(SCAN_ORIENTATIONS[step + 1]);
              this.busy = false;
            },
            () => {
              this.busy = false;
            },
          );
        }, 420);
      }
    });
  }

  // ------------------------------------------------------------------

  private runValidation(): void {
    const cellsStr = cellsToString(this.cells);
    const local = validateState(this.cells as readonly Cell[]);
    const rg = standardFrameRotation(this.cells as readonly Cell[]);
    if (!local.ok || rg === undefined) {
      const why = !local.ok
        ? `本地校验不通过：${VALIDATE_REASON_TEXT[local.reason ?? ''] ?? local.reason ?? '未知'}${
            local.suspectFace ? `（猜测可疑面=${local.suspectFace}，仅供参考）` : ''
          }`
        : '本地校验通过，但六面中心色与标准配色对不上（常见：翻滚方向与引导不符）';
      debugStats.validation = `❌ ${why}`;
      debugLog('scan', `${why}｜状态串=${cellsStr}`);
      this.enterRescan(local.suspectFace ?? this.lastFaceLetter());
      return;
    }
    this.rg = rg;
    // 关键：把扫描到的 local 系状态转到标准呈现系（绿前白顶红右）再求解，
    // 这样求解器返回的 moves 直接就是标准系，与 turnLayer/moveInstruction 的
    // 坐标系约定一致（否则「首面任意」持法下虚拟魔方会照错误层转动，复原不了）。
    const standardState = applyRotationToState(this.cells as readonly Cell[], rg);
    const standardStr = cellsToString(standardState);
    debugStats.validation = `✅ 本地校验通过（rg=${rg}），交求解器…`;
    debugLog('scan', `本地校验通过 rg=${rg}｜状态串=${cellsStr}｜标准系=${standardStr}`);
    solvingBusy.value = true;
    const t0 = performance.now();
    debugLog('solver', '开始求解（标准系，24 朝向择优）');
    void solverClient
      .solve(standardStr, 9000)
      .then((outcome) => {
        solvingBusy.value = false;
        const ms = Math.round(performance.now() - t0);
        debugLog(
          'solver',
          `求解完成 ${ms}ms ok=${outcome.ok} 步数=${outcome.moves?.length ?? '-'} B面=${outcome.backMoves ?? '-'}`,
        );
        if (outcome.ok && outcome.moves) {
          debugStats.validation = `✅ 求解成功：${outcome.moves.length}步（B面${outcome.backMoves}步，${ms}ms）`;
          this.solution = outcome.moves;
          solutionReady.value = true;
          this.enterBaseline();
        } else {
          const why =
            outcome.reason === 'no-solution'
              ? '求解器对校验通过的状态无解（异常：疑似求解器问题，不是扫描问题）'
              : `求解失败：${outcome.reason ?? '未知原因'}`;
          debugStats.validation = `❌ ${why}`;
          debugLog('solver', `${why}｜提示重扫的是最后扫的面，未必是真凶`);
          this.enterRescan((outcome.suspectFace as FaceLetter) ?? this.lastFaceLetter());
        }
      })
      .catch((e) => {
        solvingBusy.value = false;
        const msg = e instanceof Error ? e.message : String(e);
        debugStats.validation = `❌ 求解器异常：${msg}（Worker 未就绪/超时会这样）`;
        debugLog('solver', `求解异常: ${msg}`);
        this.enterRescan(this.lastFaceLetter());
      });
  }

  private solution: { face: FaceLetter; turns: 1 | 2 | 3 }[] | null = null;

  private lastFaceLetter(): FaceLetter {
    const last = this.faces[this.faces.length - 1];
    return this.faceLetterOfCenter(last.center);
  }

  private faceLetterOfCenter(color: Color): FaceLetter {
    for (const face of ['U', 'R', 'F', 'D', 'L', 'B'] as FaceLetter[]) {
      const n = FACE_FRAME[face].n;
      const idx = STICKER_SLOTS.find(
        (s) =>
          s.normal[0] === n[0] &&
          s.normal[1] === n[1] &&
          s.normal[2] === n[2] &&
          s.pos[0] === n[0] &&
          s.pos[1] === n[1] &&
          s.pos[2] === n[2],
      )?.index;
      if (idx !== undefined && this.cells[idx] === color) return face;
    }
    return 'F';
  }

  private enterRescan(suspect: FaceLetter | Color): void {
    const isFace = (x: string): x is FaceLetter =>
      x === 'U' || x === 'R' || x === 'F' || x === 'D' || x === 'L' || x === 'B';
    let faceLetter: FaceLetter;
    let centerColor: Color;
    if (typeof suspect === 'string' && isFace(suspect)) {
      faceLetter = suspect;
      const c = this.centerOfFace(faceLetter);
      if (c) {
        centerColor = c;
      } else {
        centerColor = this.faces[this.faces.length - 1].center;
        faceLetter = this.faceLetterOfCenter(centerColor);
      }
    } else {
      centerColor = suspect as Color;
      faceLetter = this.faceLetterOfCenter(centerColor);
    }
    const face =
      this.faces.find((f) => f.center === centerColor) ?? this.faces[this.faces.length - 1];
    const orient = this.orientationUpright(face.mapping.faceNormal, face.mapping.upAxis);
    const mapping = captureMappingOf(orient);

    this.state = { k: 'rescan', faceLetter, centerColor, mapping, orientIdx: orient };
    this.busy = false;
    this.lastActionSig = null;
    debugLog('scan', `进入单面重扫：${faceLetter}面（${COLOR_TEXT[centerColor]}）`);
    // 校验失败会随每次重扫反复触发：柔和提示，不刺耳
    Sfx.play('error', 0.7);
    this.setPrompt(SCAN_PROMPTS.invalid(FACE_TEXT[faceLetter]));
    void cubeView.setOrientation(orient, true, 0.6);
  }

  private centerOfFace(face: FaceLetter): Color | undefined {
    const n = FACE_FRAME[face].n;
    const idx = STICKER_SLOTS.find(
      (s) =>
        s.normal[0] === n[0] &&
        s.normal[1] === n[1] &&
        s.normal[2] === n[2] &&
        s.pos[0] === n[0] &&
        s.pos[1] === n[1] &&
        s.pos[2] === n[2],
    )?.index;
    return idx !== undefined ? (this.cells[idx] ?? undefined) : undefined;
  }

  /** 让局部轴 n 朝向用户、且 upLocal 朝世界 +Y 的朝向（重扫正立摆位） */
  private orientationUpright(n: readonly number[], upLocal: readonly number[]): number {
    for (let r = 0; r < 24; r++) {
      const fn = rotateVec(r, n as unknown as readonly [number, number, number]);
      const fu = rotateVec(r, upLocal as unknown as readonly [number, number, number]);
      if (fn[0] === 0 && fn[1] === 0 && fn[2] === 1 && fu[0] === 0 && fu[1] === 1 && fu[2] === 0) {
        return r;
      }
    }
    return orientationToShowAxis(n as unknown as readonly [number, number, number]);
  }

  private handleRescan(det: ReturnType<typeof detection.peek>, now: number): void {
    this.envHint(det, now);
    const st = this.state;
    if (st.k !== 'rescan') return;
    if (this.busy || !det.stable || !det.stableColors) return;
    const colors = det.stableColors as Color[];
    const sig = colors.join('');
    if (sig === this.lastActionSig) return;
    if (colors[4] !== st.centerColor) {
      this.lastActionSig = sig;
      this.transientPrompt(
        `先扫${FACE_TEXT[st.faceLetter]}（${COLOR_TEXT[st.centerColor]}中心那面）`,
        2.4,
        now,
      );
      return;
    }
    this.lastActionSig = sig;
    this.busy = true;
    Sfx.play('shutter');
    writeCapture(this.cells, st.mapping, colors);
    cubeView.lightFace(st.mapping.slotIndices, colors);
    debugLog('scan', `重扫${st.faceLetter}面完成，重新校验：colors=${colors.map((c) => c[0]).join('')}`);
    this.setPrompt(SCAN_PROMPTS.validating);
    this.state = { k: 'validating' };
    window.setTimeout(() => guard('scan', () => this.runValidation()), 300);
  }

  // ------------------------------------------------------------------

  private enterBaseline(): void {
    this.state = { k: 'baseline' };
    this.busy = false;
    this.lastActionSig = null;
    scanBaselineReady.value = true;
    debugLog('scan', '进入基准锁定（等待绿面朝前）');
    Sfx.play('pop');
    this.setPrompt(SCAN_PROMPTS.baseline);
    void cubeView.setOrientation(this.rg!, true, 0.8);
    void placements.set('baseline', true);
  }

  private handleBaseline(det: ReturnType<typeof detection.peek>, now: number): void {
    if (!det.stable || !det.stableColors) {
      if (det.seen && this.transientPromptUntil === 0 && now % 8 < 0.017) {
        this.transientPrompt(SCAN_PROMPTS.baselineWaiting, 2.5, now);
      }
      return;
    }
    const colors = det.stableColors as Color[];
    const sig = colors.join('');
    if (sig === this.lastActionSig) return;
    this.lastActionSig = sig;
    if (colors[4] !== 'green') {
      this.transientPrompt(SCAN_PROMPTS.baselineWaiting, 2.2, now);
      return;
    }
    if (!solutionReady.peek()) return;
    this.enterTransition();
  }

  private enterTransition(): void {
    this.state = { k: 'transition' };
    debugLog('scan', '基准锁定通过 → 转场到跟随阶段');
    Sfx.play('pop'); // 锁定确认音；「开始」信号交给跟随开场的 3-2-1 倒数
    this.tween.add({
      duration: 0.7,
      ease: Ease.inOutQuad,
      onUpdate: (t) => viewfinder.setOpacity(1 - t),
      onComplete: () => pauseViewfinder(),
    });
    void placements.set('work', true).then(() => {
      this.setPrompt(SCAN_PROMPTS.transitioning);
      window.setTimeout(
        () => {
          scanCompleted.value = {
            cells: this.cells.slice(),
            rg: this.rg!,
            moves: (this.solution ?? []).slice(),
          };
        },
        autoDemoDelay(),
      );
    });
  }

  /** autodemo / 键盘调试：直接注入一个完整扫描结果（cells 串） */
  debugInject(cellString: string): void {
    const cells = stringToCells(cellString);
    this.cells = cells.slice();
    this.faces = [];
    for (let i = 0; i < 6; i++) {
      const orient = SCAN_ORIENTATIONS[i];
      const mapping = captureMappingOf(orient);
      const colors = mapping.slotIndices.map((idx) => cells[idx]) as Color[];
      this.faces.push({ center: colors[4], mapping, orientIdx: orient });
    }
    scannedFaces.value = 6;
    cubeView.setAllGray();
    for (const face of this.faces) {
      cubeView.lightFace(
        face.mapping.slotIndices,
        face.mapping.slotIndices.map((idx) => cells[idx]),
      );
    }
    this.state = { k: 'validating' };
    this.setPrompt(SCAN_PROMPTS.validating);
    window.setTimeout(() => this.runValidation(), 250);
  }

  /** 跳过基准锁定（autodemo 用） */
  debugSkipBaseline(): void {
    if (this.state.k === 'baseline') this.enterTransition();
  }
}

const autoDemoDelay = (): number => (autoDemoFlag() ? 250 : 650);
let autoDemoOn = false;
const autoDemoFlag = (): boolean => autoDemoOn;
export const setScanAutoDemo = (v: boolean): void => {
  autoDemoOn = v;
};

export let scanFlow: ScanFlow;

export class ScanFlowSystem extends createSystem({}) {
  private flow: ScanFlow = new ScanFlow();

  init(): void {
    scanFlow = this.flow;
    this.cleanupFuncs.push(
      rescanRequested.subscribe(() => {
        // 回到扫描流程（长按触发，按设计是"无压力的正常操作"而非报错）
        Sfx.play('click');
        scanCompleted.value = null;
        this.flow.begin();
      }),
    );
    this.flow.begin();
  }

  update(delta: number, time: number): void {
    this.flow.update(delta, time);
  }
}
