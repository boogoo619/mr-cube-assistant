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
    this.lastActionSig = null;
    this.transientPromptUntil = 0;
    solutionReady.value = false;
    solvingBusy.value = false;
    scannedFaces.value = 0;
    scanBaselineReady.value = false;
    flowPhase.value = 'scanning';
    cubeView.setAllGray();
    cubeView.setOrientation(0, false);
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
    const centers = this.faces.map((f) => COLOR_TEXT[f.center][0]).join('');
    return `${this.state.k}${this.state.k === 'scan-next' ? this.state.step : ''} busy=${this.busy ? 1 : 0} 面[${centers}]`;
  }

  update(dt: number, now: number): void {
    this.tween.update(dt);
    debugStats.scan = this.debugState();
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
      debugLog('scan', `重复面提醒：center=${colors[4]} sig=${sig}`);
      return;
    }
    this.lastActionSig = sig;
    this.capture(st.step, colors);
  }

  private capture(step: number, colors: Color[]): void {
    this.busy = true;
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
    const local = validateState(this.cells as readonly Cell[]);
    const rg = standardFrameRotation(this.cells as readonly Cell[]);
    debugLog('scan', `本地校验 ok=${local.ok} reason=${local.reason ?? '-'} suspect=${local.suspectFace ?? '-'} rg=${rg ?? '-'}`);
    if (!local.ok || rg === undefined) {
      this.enterRescan(local.suspectFace ?? this.lastFaceLetter());
      return;
    }
    this.rg = rg;
    solvingBusy.value = true;
    const t0 = performance.now();
    debugLog('solver', '开始求解（24 朝向择优）');
    void solverClient
      .solve(cellsToString(this.cells), 9000)
      .then((outcome) => {
        solvingBusy.value = false;
        debugLog(
          'solver',
          `求解完成 ${Math.round(performance.now() - t0)}ms ok=${outcome.ok} 步数=${outcome.moves?.length ?? '-'} B面=${outcome.backMoves ?? '-'}`,
        );
        if (outcome.ok && outcome.moves) {
          this.solution = outcome.moves;
          solutionReady.value = true;
          this.enterBaseline();
        } else {
          this.enterRescan((outcome.suspectFace as FaceLetter) ?? this.lastFaceLetter());
        }
      })
      .catch((e) => {
        solvingBusy.value = false;
        debugLog('solver', `求解异常: ${e instanceof Error ? e.message : String(e)}`);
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
    this.setPrompt(SCAN_PROMPTS.validating);
    this.state = { k: 'validating' };
    window.setTimeout(() => this.runValidation(), 300);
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
    Sfx.play('go');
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
