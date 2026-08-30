/** @iwsdk/core 的最小桩：离线驱动 ControlPanelSystem 绘制路径用。 */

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
    player: unknown = null;
    cleanupFuncs: Array<() => void> = [];
    update(_delta: number): void {}
  };

export const SRGBColorSpace = 1;

/** 最小实数向量（仅供离线校验做几何断言；勿扩展为通用 Three 桩） */
export class Vector3 {
  constructor(
    public x = 0,
    public y = 0,
    public z = 0,
  ) {}
  set(x: number, y: number, z: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }
  copy(v: Vector3): this {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    return this;
  }
  addScaledVector(v: Vector3, s: number): this {
    this.x += v.x * s;
    this.y += v.y * s;
    this.z += v.z * s;
    return this;
  }
  subVectors(a: Vector3, b: Vector3): this {
    this.x = a.x - b.x;
    this.y = a.y - b.y;
    this.z = a.z - b.z;
    return this;
  }
  crossVectors(a: Vector3, b: Vector3): this {
    const x = a.y * b.z - a.z * b.y;
    const y = a.z * b.x - a.x * b.z;
    const z = a.x * b.y - a.y * b.x;
    return this.set(x, y, z);
  }
  dot(v: Vector3): number {
    return this.x * v.x + this.y * v.y + this.z * v.z;
  }
  negate(): this {
    return this.set(-this.x, -this.y, -this.z);
  }
  normalize(): this {
    const len = Math.hypot(this.x, this.y, this.z);
    return len > 0 ? this.set(this.x / len, this.y / len, this.z / len) : this;
  }
  lerp(v: Vector3, t: number): this {
    this.x += (v.x - this.x) * t;
    this.y += (v.y - this.y) * t;
    this.z += (v.z - this.z) * t;
    return this;
  }
  distanceTo(v: Vector3): number {
    return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
  }
}

export class Euler {
  constructor(
    public x = 0,
    public y = 0,
    public z = 0,
    public order: string = 'XYZ',
  ) {}
  set(_x: number, _y: number, _z: number, _order?: string): this {
    return this;
  }
}

export class Quaternion {
  constructor() {}
  setFromAxisAngle(): this {
    return this;
  }
  setFromEuler(): this {
    return this;
  }
  slerp(): this {
    return this;
  }
  copy(): this {
    return this;
  }
}

export class CanvasTexture {
  colorSpace = 0;
  needsUpdate = false;
}

export class Group {
  visible = true;
  position = { copy(): void {}, set(): void {} };
  quaternion = { copy(): void {} };
  add(): void {}
  /** 离线驱动 poke/闭锁路径：坐标视为已在面板局部系 */
  worldToLocal<T>(p: T): T {
    return p;
  }
}

export class Mesh {
  renderOrder = 0;
  visible = true;
  position = {
    set(): void {},
  };
  scale = {
    setScalar(): void {},
  };
}

export class MeshBasicMaterial {
  opacity = 1;
  constructor(_opts: unknown) {}
}

export class PlaneGeometry {
  constructor(_w: number, _h: number) {}
}
