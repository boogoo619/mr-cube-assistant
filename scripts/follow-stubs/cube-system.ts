/**
 * cube-system 的可观测桩：turnLayer 挂在假时钟上，动画在 sim 时间推进到
 * end 时刻才 resolve —— 让 FollowFlow 的节奏（ANIM_PLAY + SPEEDS[speed]）
 * 可以被离线测量。同时记录 hint/countdown 面板调用供断言。
 */
import { Group } from 'three';
import type { Move } from '../../src/lib/cube/model.ts';

interface PendingAnim {
  end: number;
  resolve: () => void;
}

export interface TurnCall {
  t: number;
  face: string;
  dur: number;
  reverse: boolean;
}

export interface TiltCall {
  t: number;
  face: string | null;
}

export const sim = {
  now: 0,
  pending: [] as PendingAnim[],
  turnCalls: [] as TurnCall[],
  tiltCalls: [] as TiltCall[],
  reset(): void {
    this.now = 0;
    this.pending = [];
    this.turnCalls = [];
    this.tiltCalls = [];
  },
  /** 推进假时钟并结算到期的动画 promise */
  advance(dt: number): void {
    this.now += dt;
    const due = this.pending.filter((p) => p.end <= this.now);
    this.pending = this.pending.filter((p) => p.end > this.now);
    for (const p of due) p.resolve();
  },
};

export const cubeView = {
  /** 庆祝彩纸的喷发原点（celebration-system 取世界位置用） */
  root: new Group(),

  /** 面板呼出/收起驱动的补间暂停记录（断言用） */
  pausedLog: [] as boolean[],

  setPaused(v: boolean): void {
    this.pausedLog.push(v);
  },

  turnLayer(move: Move, _rg: number, duration: number, reverse = false): Promise<void> {
    sim.turnCalls.push({ t: sim.now, face: move.face, dur: duration, reverse });
    return new Promise<void>((r) => {
      sim.pending.push({ end: sim.now + duration, resolve: r });
    });
  },
  setLayerHighlight(): void {},
  setArrow(): void {},
  setStepTilt(move: Move | null): void {
    sim.tiltCalls.push({ t: sim.now, face: move?.face ?? null });
  },
  startCelebrate(): void {},
  stopCelebrate(): void {},
};

export const hintPanel = {
  texts: [] as string[],
  setText(t: string): void {
    this.texts.push(t);
  },
};

export const countdownPanel = {
  log: [] as string[],
  setText(t: string): void {
    this.log.push(t);
  },
  setOpacity(): void {},
};
