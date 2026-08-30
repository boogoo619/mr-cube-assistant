/**
 * FollowFlowSystem — 跟随阶段（DESIGN §6）。
 *
 * 手动模式：当前步无限循环（1.5s 转动 → 停顿 → 0.3s 倒放复位 → 重播），
 *   上一步/下一步由玩家驱动，可连点连退。
 * 自动模式：指示一步 → 立即播放动画（慢速让玩家看清）→ 停顿观察/操作
 *   → 下一步。节奏由倍速阶梯控制（慢一点/常速/快一点，连点连调，
 *   0.5×–4×；常速 = 1.5s 动画 + 2.5s 停顿）；倍速跨重扫保留；
 *   面板展开即冻结（当前动画播完停在完成姿态），收起后倒数 3 秒恢复并直接播放，
 *   倒数期间再靠近立即取消；任何进入自动的路径（含跟随开场）都经过同一倒数 ——
 *   绿面锁定转场后先 3-2-1 倒数给玩家就位时间，倒数结束立即播第一步。
 *
 * 记账约定：cubeAt = 'pre' | 'post' 表示魔方相对当前演示步的前/后置状态。
 */

import { createSystem } from '@iwsdk/core';
import type { FaceLetter, Move } from '../lib/cube/model';
import { moveInstruction, progressText, FOLLOW_PROMPTS } from '../lib/follow/instructions';
import {
  flowPhase,
  followMode,
  panelExpanded,
  rescanRequested,
  scanCompleted,
  type PlayMode,
} from '../app/state';
import { cubeView, hintPanel, countdownPanel } from './cube-system';
import { Sfx } from '../app/sounds';
import { debugLog, debugStats } from '../app/debug';

const SPEED_LADDER = [0.5, 0.75, 1, 1.5, 2, 3, 4]; // 播放倍速阶梯（慢一点/快一点连点连调）
const BASE_DWELL = 2.5; // 常速：播放完成后的停顿秒数（观察/操作）
const BASE_ANIM = 1.5; // 常速：正向演示动画时长
const MIN_ANIM = 0.3; // 倍速下动画时长下限
const MANUAL_PLAY = 1.5; // 手动模式循环动画（玩家自定节奏，不随倍速）
const ANIM_REWIND = 0.3;
const MANUAL_HOLD = 1.2;
const MANUAL_PAUSE = 0.45;
const COUNTDOWN_SEC = 3;
const FACES: FaceLetter[] = ['U', 'R', 'F', 'D', 'L', 'B'];

export interface FollowState {
  mode: PlayMode;
  stepIndex: number;
  total: number;
  speed: number;
  running: boolean;
  frozen: boolean;
  countdown: number | null;
  celebrating: boolean;
  canPrev: boolean;
  canNext: boolean;
}

class FollowFlow {
  steps: Move[] = [];
  rg = 0;
  mode: PlayMode = 'auto';
  /** 倍速阶梯下标（SPEED_LADDER），跨重扫保留 */
  ladderIdx = SPEED_LADDER.indexOf(1);
  i = 0;
  animating = false;
  /** 魔方相对 steps[i] 的状态（手动循环维护） */
  cubeAt: 'pre' | 'post' = 'pre';
  manual: { phase: 'play' | 'hold' | 'rewind' | 'pause'; t: number } | null = null;
  autoElapsed = 0;
  frozen = false;
  countdown: number | null = null;
  countdownShownDigit = -1;
  pendingPrev = 0;
  started = false;
  celebrating = false;
  private pendingManualAfterAuto = false;
  /** 会话代号：start/requestRescan 时递增；在飞回调据此识别自己已过期并作废 */
  private epoch = 0;

  start(cells: readonly (string | null)[], rg: number, moves: readonly Move[]): void {
    void cells;
    this.epoch++;
    this.rg = rg;
    this.steps = moves.slice();
    this.started = true;
    this.mode = 'auto';
    followMode.value = 'auto';
    this.i = 0;
    this.animating = false;
    this.manual = null;
    this.cubeAt = 'pre';
    this.autoElapsed = 0;
    this.frozen = false;
    this.countdown = null;
    this.pendingPrev = 0;
    this.celebrating = false;
    this.pendingManualAfterAuto = false;
    this.hideCountdown();
    cubeView.setPaused(false);
    flowPhase.value = 'following';
    debugLog('follow', `跟随开始：${moves.length} 步，模式=${this.mode}`);
    this.showStep(0);
    this.startCountdown(); // 绿面锁定后 3-2-1 倒数让玩家就位，结束即播第一步
  }

  get total(): number {
    return this.steps.length;
  }

  // ------------------------------------------------------------------
  // 控制面板 / 键盘 API
  // ------------------------------------------------------------------

  getState(): FollowState {
    return {
      mode: this.mode,
      stepIndex: this.i,
      total: this.total,
      speed: this.speedFactor,
      running:
        this.started &&
        this.mode === 'auto' &&
        !this.frozen &&
        this.countdown === null &&
        !this.celebrating,
      frozen: this.frozen,
      countdown: this.countdown,
      celebrating: this.celebrating,
      canPrev: this.started && this.mode === 'manual' && this.i > 0,
      canNext: this.started && this.mode === 'manual' && !this.celebrating,
    };
  }

  /** 手动：下一步 */
  next(): void {
    if (!this.started || this.celebrating || this.animating) return;
    if (this.mode !== 'manual') return;
    Sfx.play('click');
    if (this.cubeAt === 'post') {
      // 已转过当前步：直接前进
      if (this.i >= this.total - 1) {
        this.celebrate();
        return;
      }
      this.i++;
      this.showStep(this.i);
      this.startManualLoop();
    } else {
      // 前置状态：把当前步正向播完再前进
      if (this.i >= this.total - 1) {
        this.finishLastStep();
        return;
      }
      this.manual = null;
      this.animating = true;
      const ep = this.epoch;
      void cubeView.turnLayer(this.steps[this.i], this.rg, MANUAL_PLAY).then(() => {
        if (this.epoch !== ep) return; // 重扫/新会话已开始，本回调作废
        this.animating = false;
        this.i++;
        this.showStep(this.i);
        this.startManualLoop();
      });
    }
  }

  /** 手动：上一步（可连点连退） */
  prev(): void {
    if (!this.started || this.celebrating || this.mode !== 'manual') return;
    if (this.i <= 0) {
      Sfx.play('error', 0.35);
      return;
    }
    if (this.animating) {
      this.pendingPrev = Math.min(this.pendingPrev + 1, 3);
      return;
    }
    Sfx.play('click');
    this.undoToPrev();
  }

  private undoToPrev(): void {
    this.manual = null;
    this.animating = true;
    const ep = this.epoch;
    // post → 撤销当前步与上一步；pre → 只撤销上一步
    const undos = this.cubeAt === 'post' ? [this.i, this.i - 1] : [this.i - 1];
    const run = (queue: number[]): void => {
      const idx = queue.shift();
      if (idx === undefined) {
        if (this.epoch !== ep) return;
        this.animating = false;
        this.i--;
        this.showStep(this.i);
        this.startManualLoop();
        if (this.pendingPrev > 0 && this.i > 0) {
          this.pendingPrev--;
          this.undoToPrev();
        }
        return;
      }
      void cubeView.turnLayer(this.steps[idx], this.rg, ANIM_REWIND + 0.12, true).then(() => {
        if (this.epoch !== ep) return; // 重扫后不得继续倒放
        run(queue);
      });
    };
    run(undos.slice());
  }

  private finishLastStep(): void {
    this.manual = null;
    this.animating = true;
    const ep = this.epoch;
    void cubeView.turnLayer(this.steps[this.i], this.rg, MANUAL_PLAY).then(() => {
      if (this.epoch !== ep) return;
      this.animating = false;
      this.i++;
      this.celebrate();
    });
  }

  setMode(mode: PlayMode): void {
    if (!this.started || this.celebrating || mode === this.mode) return;
    debugLog('follow', `切换模式 → ${mode}`);
    Sfx.play('click');
    if (mode === 'manual') {
      // 自动 → 手动：停在当前步并循环
      this.cancelCountdown();
      this.frozen = false;
      this.mode = 'manual';
      followMode.value = 'manual';
      if (this.animating) {
        this.pendingManualAfterAuto = true; // 动画播完由 update 接管
      } else {
        this.showStep(this.i);
        this.startManualLoop();
      }
    } else {
      // 手动 → 自动：统一倒数 3 秒进入节奏
      this.mode = 'auto';
      followMode.value = 'auto';
      this.manual = null;
      if (this.cubeAt === 'post') this.i++; // post = 下一步的前置
      this.cubeAt = 'pre';
      this.autoElapsed = 0;
      if (panelExpanded.peek()) {
        this.frozen = true; // 展开即冻结
      } else {
        this.startCountdown();
      }
    }
  }

  /** 慢一点(-1)/快一点(+1)：沿倍速阶梯移动，端点处给错误音反馈 */
  speedStep(dir: 1 | -1): void {
    const next = this.ladderIdx + dir;
    if (next < 0 || next >= SPEED_LADDER.length) {
      Sfx.play('error', 0.35);
      return;
    }
    this.ladderIdx = next;
    Sfx.play('click', 0.7);
  }

  /** 恢复常速（已是常速则静默，由面板侧给轻反馈） */
  speedReset(): void {
    if (this.speedFactor === 1) return;
    this.ladderIdx = SPEED_LADDER.indexOf(1);
    Sfx.play('click', 0.7);
  }

  get speedFactor(): number {
    return SPEED_LADDER[this.ladderIdx];
  }

  private dwellSec(): number {
    return BASE_DWELL / this.speedFactor;
  }

  private animSec(): number {
    return Math.max(MIN_ANIM, BASE_ANIM / this.speedFactor);
  }

  /** 面板展开/收起：展开即时冻结示范（含当前动画，任意模式），收起后自动模式经倒数恢复 */
  setPanelExpanded(expanded: boolean): void {
    panelExpanded.value = expanded;
    // 菜单呼出 → 永远自动暂停：补间冻结在当前姿态，恢复后从断点续走
    // （一切状态推进都以 turnLayer 的 promise 为准，冻结期间不会有记账漂移）
    cubeView.setPaused(expanded);
    if (!this.started || this.celebrating) return;
    if (expanded) {
      if (this.mode === 'auto') {
        this.frozen = true; // 冻结：不再步进（当前动画由补间暂停停在中途）
        this.cancelCountdown();
      }
      // 手动模式：循环动画被补间暂停自然停住，无需额外标志
    } else if (this.mode === 'auto' && this.frozen && this.countdown === null) {
      this.startCountdown();
    }
  }

  requestRescan(): void {
    if (!this.started) return;
    debugLog('follow', '长按触发重新扫描');
    cubeView.setPaused(false); // 键盘直达重扫不经面板收起，确保补间恢复
    this.clearStepVisuals();
    this.manual = null;
    this.animating = false;
    this.countdown = null;
    this.hideCountdown();
    this.started = false;
    this.celebrating = false;
    // 作废本会话全部在飞回调（转动完成后不得再 showStep/续转/庆祝），
    // 并把会话状态清零 —— 残留的 steps/i 不得影响下一次扫描-跟随。
    this.epoch++;
    this.steps = [];
    this.i = 0;
    this.cubeAt = 'pre';
    this.autoElapsed = 0;
    this.frozen = false;
    this.pendingPrev = 0;
    this.pendingManualAfterAuto = false;
    cubeView.stopCelebrate();
    rescanRequested.value = rescanRequested.peek() + 1;
  }

  /** 调试：跳过剩余步骤直接庆祝（键盘 C，秒进庆祝验证舞蹈/彩纸） */
  debugCelebrate(): void {
    if (!this.started || this.celebrating) return;
    this.i = this.total;
    this.celebrate();
  }

  // ------------------------------------------------------------------

  private showStep(i: number): void {
    const step = this.steps[i];
    if (!step) return;
    hintPanel.setText(moveInstruction(step), progressText(i, this.total));
    cubeView.setLayerHighlight(step, this.rg, true);
    cubeView.setArrow(step, this.rg, true);
    cubeView.setStepTilt(step); // 整体倾斜露出目标面与箭头
  }

  private clearStepVisuals(): void {
    for (const f of FACES) {
      cubeView.setLayerHighlight({ face: f, turns: 1 }, this.rg, false);
      cubeView.setArrow({ face: f, turns: 1 }, this.rg, false);
    }
    cubeView.setStepTilt(null);
  }

  private startManualLoop(): void {
    this.manual = { phase: 'play', t: 0 };
    this.cubeAt = 'pre';
    this.animating = true;
    const ep = this.epoch;
    void cubeView.turnLayer(this.steps[this.i], this.rg, MANUAL_PLAY).then(() => {
      if (this.epoch !== ep) return;
      this.animating = false;
    });
  }

  // ------------------------------------------------------------------

  private startCountdown(): void {
    this.countdown = COUNTDOWN_SEC;
    this.countdownShownDigit = -1;
    debugLog('follow', '3 秒倒数后开始/恢复自动播放');
  }

  private cancelCountdown(): void {
    this.countdown = null;
    this.hideCountdown();
  }

  private hideCountdown(): void {
    countdownPanel.setOpacity(0);
  }

  private updateCountdown(dt: number): void {
    if (this.countdown === null) return;
    this.countdown -= dt;
    const digit = Math.ceil(Math.max(this.countdown, 0.001));
    if (digit !== this.countdownShownDigit) {
      this.countdownShownDigit = digit;
      if (digit > 0 && digit <= COUNTDOWN_SEC) {
        countdownPanel.setText(String(digit));
        countdownPanel.setOpacity(1);
        Sfx.play('tick');
      }
    }
    if (this.countdown <= 0) {
      this.countdown = null;
      this.hideCountdown();
      if (panelExpanded.peek()) {
        this.frozen = true;
      } else {
        this.frozen = false; // 解除展开冻结 —— 否则 updateAuto 永远早退（面板展开过一次就再也不同步）
        Sfx.play('go');
        this.autoElapsed = Infinity; // 倒数已让玩家就位，恢复后直接播放当前步
      }
    }
  }

  private celebrate(): void {
    if (!this.started || this.celebrating) return;
    debugLog('follow', '全部完成 🎉');
    this.celebrating = true;
    this.manual = null;
    flowPhase.value = 'celebrating';
    this.clearStepVisuals();
    cubeView.startCelebrate();
    Sfx.play('success');
    hintPanel.setText(FOLLOW_PROMPTS.done);
  }

  update(dt: number): void {
    if (!this.started) return;
    this.updateCountdown(dt);

    if (this.pendingManualAfterAuto && !this.animating) {
      this.pendingManualAfterAuto = false;
      this.mode = 'manual';
      followMode.value = 'manual';
      this.showStep(this.i);
      this.startManualLoop();
      return;
    }

    if (this.mode === 'manual' && !this.animating && this.pendingPrev > 0 && this.i > 0) {
      this.pendingPrev--;
      this.undoToPrev();
    }

    if (this.celebrating) return;

    if (this.mode === 'manual') {
      this.updateManualLoop(dt);
    } else {
      this.updateAuto(dt);
    }
  }

  private updateManualLoop(dt: number): void {
    const m = this.manual;
    if (!m) return;
    m.t += dt;
    if (m.phase === 'play' || m.phase === 'rewind') {
      if (!this.animating && m.t > 0.05) {
        // 动画已完成，推进阶段
        if (m.phase === 'play') {
          m.phase = 'hold';
          this.cubeAt = 'post';
        } else {
          m.phase = 'pause';
          this.cubeAt = 'pre';
        }
        m.t = 0;
      }
      return;
    }
    if (m.phase === 'hold' && m.t >= MANUAL_HOLD) {
      m.phase = 'rewind';
      m.t = 0;
      this.animating = true;
      const ep = this.epoch;
      void cubeView.turnLayer(this.steps[this.i], this.rg, ANIM_REWIND, true).then(() => {
        if (this.epoch !== ep) return;
        this.animating = false;
      });
    } else if (m.phase === 'pause' && m.t >= MANUAL_PAUSE) {
      m.phase = 'play';
      m.t = 0;
      this.animating = true;
      const ep = this.epoch;
      void cubeView.turnLayer(this.steps[this.i], this.rg, MANUAL_PLAY).then(() => {
        if (this.epoch !== ep) return;
        this.animating = false;
      });
    }
  }

  /** 自动模式：立即播放当前步动画（播完后停顿 dwellSec 再播下一步），动画时长随倍速 */
  private playAutoStep(): void {
    this.autoElapsed = 0;
    this.animating = true;
    const step = this.steps[this.i];
    const ep = this.epoch;
    void cubeView.turnLayer(step, this.rg, this.animSec()).then(() => {
      if (this.epoch !== ep) return; // 重扫后不得推进/庆祝
      this.animating = false;
      this.i++;
      debugStats.follow = `第${this.i}/${this.total}步 ${this.mode}`;
      if (this.i >= this.total) {
        this.celebrate();
      } else {
        this.showStep(this.i);
      }
    });
  }

  private updateAuto(dt: number): void {
    if (this.frozen || this.countdown !== null) return;
    if (this.animating) return; // 停顿计时只在动画结束后推进
    if (this.i >= this.total) {
      this.celebrate();
      return;
    }
    this.autoElapsed += dt;
    if (this.autoElapsed >= this.dwellSec()) {
      this.playAutoStep();
    }
  }
}

export let followFlow: FollowFlow;

export class FollowFlowSystem extends createSystem({}) {
  private flow: FollowFlow = new FollowFlow();

  init(): void {
    followFlow = this.flow;
    this.cleanupFuncs.push(
      scanCompleted.subscribe((payload) => {
        if (!payload) return;
        this.flow.start(payload.cells, payload.rg, payload.moves);
      }),
    );
  }

  update(delta: number): void {
    this.flow.update(delta);
  }
}
