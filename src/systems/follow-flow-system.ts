/**
 * FollowFlowSystem — 跟随阶段（DESIGN §6）。
 *
 * 手动模式：当前步无限循环（0.8s 转动 → 停顿 → 0.3s 倒放复位 → 重播），
 *   上一步/下一步由玩家驱动，可连点连退。
 * 自动模式：定时步进（悠闲 6s / 标准 4s / 熟练 2.5s，含动画）；
 *   面板展开即冻结（当前动画播完停在完成姿态），收起后倒数 3 秒恢复，
 *   倒数期间再靠近立即取消；任何进入自动的路径都经过同一倒数。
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
  speedIndex,
  type PlayMode,
} from '../app/state';
import { cubeView, hintPanel, countdownPanel } from './cube-system';
import { Sfx } from '../app/sounds';
import { debugLog, debugStats } from '../app/debug';

const SPEEDS = [6, 4, 2.5]; // 秒/步（含动画）
const ANIM_PLAY = 0.8;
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
  speed = 1;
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

  start(cells: readonly (string | null)[], rg: number, moves: readonly Move[]): void {
    void cells;
    this.rg = rg;
    this.steps = moves.slice();
    this.started = true;
    this.mode = 'auto';
    followMode.value = 'auto';
    this.speed = speedIndex.peek();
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
    flowPhase.value = 'following';
    debugLog('follow', `跟随开始：${moves.length} 步，模式=${this.mode}`);
    Sfx.play('pop');
    this.showStep(0);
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
      speed: this.speed,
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
      void cubeView.turnLayer(this.steps[this.i], this.rg, 0.65).then(() => {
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
    // post → 撤销当前步与上一步；pre → 只撤销上一步
    const undos = this.cubeAt === 'post' ? [this.i, this.i - 1] : [this.i - 1];
    const run = (queue: number[]): void => {
      const idx = queue.shift();
      if (idx === undefined) {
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
        run(queue);
      });
    };
    run(undos.slice());
  }

  private finishLastStep(): void {
    this.manual = null;
    this.animating = true;
    void cubeView.turnLayer(this.steps[this.i], this.rg, ANIM_PLAY).then(() => {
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

  setSpeed(idx: number): void {
    if (idx === this.speed) return;
    this.speed = idx;
    speedIndex.value = idx;
    Sfx.play('click', 0.7);
  }

  /** 面板展开/收起（自动模式冻结与恢复） */
  setPanelExpanded(expanded: boolean): void {
    panelExpanded.value = expanded;
    if (!this.started || this.celebrating || this.mode !== 'auto') return;
    if (expanded) {
      this.frozen = true; // 冻结：当前动画自然播完停在完成姿态
      this.cancelCountdown();
    } else if (this.frozen && this.countdown === null) {
      this.startCountdown();
    }
  }

  requestRescan(): void {
    if (!this.started) return;
    debugLog('follow', '长按触发重新扫描');
    this.clearStepVisuals();
    this.manual = null;
    this.animating = false;
    this.countdown = null;
    this.hideCountdown();
    this.started = false;
    this.celebrating = false;
    cubeView.stopCelebrate();
    rescanRequested.value = rescanRequested.peek() + 1;
  }

  // ------------------------------------------------------------------

  private showStep(i: number): void {
    const step = this.steps[i];
    if (!step) return;
    hintPanel.setText(moveInstruction(step), progressText(i, this.total));
    cubeView.setLayerHighlight(step, this.rg, true);
    cubeView.setArrow(step, this.rg, true);
  }

  private clearStepVisuals(): void {
    for (const f of FACES) {
      cubeView.setLayerHighlight({ face: f, turns: 1 }, this.rg, false);
      cubeView.setArrow({ face: f, turns: 1 }, this.rg, false);
    }
  }

  private startManualLoop(): void {
    this.manual = { phase: 'play', t: 0 };
    this.cubeAt = 'pre';
    this.animating = true;
    void cubeView.turnLayer(this.steps[this.i], this.rg, ANIM_PLAY).then(() => {
      this.animating = false;
    });
  }

  // ------------------------------------------------------------------

  private startCountdown(): void {
    this.countdown = COUNTDOWN_SEC;
    this.countdownShownDigit = -1;
    debugLog('follow', '面板收起 → 3 秒倒数恢复自动');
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
        Sfx.play('go');
        this.autoElapsed = 0;
      }
    }
  }

  private celebrate(): void {
    if (this.celebrating) return;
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
      void cubeView.turnLayer(this.steps[this.i], this.rg, ANIM_REWIND, true).then(() => {
        this.animating = false;
      });
    } else if (m.phase === 'pause' && m.t >= MANUAL_PAUSE) {
      m.phase = 'play';
      m.t = 0;
      this.animating = true;
      void cubeView.turnLayer(this.steps[this.i], this.rg, ANIM_PLAY).then(() => {
        this.animating = false;
      });
    }
  }

  private updateAuto(dt: number): void {
    if (this.frozen || this.countdown !== null) return;
    if (this.animating) return; // 动画自然播完（冻结时停在完成姿态）
    if (this.i >= this.total) {
      this.celebrate();
      return;
    }
    this.autoElapsed += dt;
    if (this.autoElapsed >= SPEEDS[this.speed]) {
      this.autoElapsed = 0;
      const step = this.steps[this.i];
      this.animating = true;
      void cubeView.turnLayer(step, this.rg, ANIM_PLAY).then(() => {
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
