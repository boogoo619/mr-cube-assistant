/**
 * 极简补间引擎 — 事件时创建（非每帧分配），update 内零分配。
 */

export type EaseFn = (t: number) => number;

export const Ease = {
  linear: (t: number) => t,
  outCubic: (t: number) => 1 - Math.pow(1 - t, 3),
  inOutQuad: (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  outBack: (t: number) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
} as const;

export interface TweenConfig {
  duration: number;
  onUpdate: (t: number) => void;
  onComplete?: () => void;
  ease?: EaseFn;
  /** 完成后自动回收（默认 true；false 供 reset 型复用） */
  autoRecycle?: boolean;
}

export class TweenHandle {
  active = false;
  elapsed = 0;
  duration = 1;
  ease: EaseFn = Ease.linear;
  onUpdate: ((t: number) => void) | undefined;
  onComplete: (() => void) | undefined;
  autoRecycle = true;

  reset(config: TweenConfig): void {
    this.active = true;
    this.elapsed = 0;
    this.duration = Math.max(config.duration, 0.0001);
    this.ease = config.ease ?? Ease.linear;
    this.onUpdate = config.onUpdate;
    this.onComplete = config.onComplete;
    this.autoRecycle = config.autoRecycle ?? true;
  }

  cancel(): void {
    this.active = false;
    this.onUpdate = undefined;
    this.onComplete = undefined;
  }
}

export class TweenManager {
  private pool: TweenHandle[] = [];
  private active: TweenHandle[] = [];
  private paused = false;

  /** 暂停/恢复全部补间（面板呼出时冻结当前动画，恢复后自然续走） */
  setPaused(v: boolean): void {
    this.paused = v;
  }

  add(config: TweenConfig): TweenHandle {
    const handle = this.pool.pop() ?? new TweenHandle();
    handle.reset(config);
    this.active.push(handle);
    config.onUpdate(0);
    return handle;
  }

  update(dt: number): void {
    if (this.paused) return;
    for (let i = this.active.length - 1; i >= 0; i--) {
      const tw = this.active[i];
      if (!tw.active) {
        this.active.splice(i, 1);
        this.pool.push(tw);
        continue;
      }
      tw.elapsed += dt;
      const raw = Math.min(tw.elapsed / tw.duration, 1);
      tw.onUpdate?.(tw.ease(raw));
      if (raw >= 1) {
        this.active.splice(i, 1);
        const done = tw.onComplete;
        tw.onUpdate = undefined;
        tw.onComplete = undefined;
        if (tw.autoRecycle) this.pool.push(tw);
        done?.();
      }
    }
  }

  /** 取消全部活动补间（重置用）：onComplete 不再触发，句柄回池复用 */
  cancelAll(): void {
    for (const tw of this.active) tw.cancel();
    this.pool.push(...this.active);
    this.active.length = 0;
  }

  get busyCount(): number {
    return this.active.length;
  }
}
