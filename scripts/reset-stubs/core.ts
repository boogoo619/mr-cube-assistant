/** @iwsdk/core 的重扫回归桩：three 全量再导出（驱动真实 VirtualCubeView）+ signal/createSystem。 */
export * from 'three';

type Listener<T> = (value: T) => void;

export class Signal<T> {
  private listeners: Listener<T>[] = [];
  constructor(private current: T) {}
  get value(): T {
    return this.current;
  }
  set value(v: T) {
    this.current = v;
    for (const l of [...this.listeners]) l(v);
  }
  peek(): T {
    return this.current;
  }
  subscribe(fn: Listener<T>): () => void {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
    };
  }
}

export const signal = <T>(initial: T): Signal<T> => new Signal<T>(initial);

export const createSystem =
  (_query: unknown = {}) =>
  class StubSystem {
    world: unknown = null;
    cleanupFuncs: Array<() => void> = [];
    update(_delta: number): void {}
  };
