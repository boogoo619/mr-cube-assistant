/**
 * 虚拟魔方 3D 视图 — 贯穿扫描与跟随两阶段的同一个魔方。
 *
 * 层级：root(位置/缩放/摇晃) → body(呈现朝向) → pivot(临时层旋转) / cubies。
 * 贴纸颜色只在扫描采集时写入；跟随阶段的转动只做网格物理旋转，
 * 转完吸附到精确整数格位（24 旋转群），无累积漂移、无需重新贴色。
 */

import {
  BoxGeometry,
  Color,
  ConeGeometry,
  DoubleSide,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  Shape,
  ShapeGeometry,
  TorusGeometry,
  Vector3,
} from '@iwsdk/core';
import {
  type Color as CubeColor,
  type Move,
  FACE_FRAME,
  STICKER_SLOTS,
  invertRotation,
  rotateVec,
  rotationMatrix,
  type Vec3,
} from '../lib/cube/model';
import { COLOR_HEX } from './text-panel';
import { Ease, TweenManager } from './tween';

const CUBIE = 0.0548; // 单个块边长（米）
const GAP = 0.0016; // 块间缝隙
const STEP = CUBIE + GAP;
const STICKER = 0.0452;
const BODY_HALF = CUBIE / 2;
export const CUBE_EXTENT = STEP * 1.5; // 半边长（含缝）

const GRAY = '#8d939e';

const vecKey = (p: Vec3): string => `${p[0]},${p[1]},${p[2]}`;

/** 整数矩阵 → 四元数 */
export const quatOfRotation = (r: number): Quaternion => {
  const m = rotationMatrix(r);
  const m4 = new Matrix4().set(
    m[0][0], m[0][1], m[0][2], 0,
    m[1][0], m[1][1], m[1][2], 0,
    m[2][0], m[2][1], m[2][2], 0,
    0, 0, 0, 1,
  );
  return new Quaternion().setFromRotationMatrix(m4);
};

/** 24 旋转群四元数（吸附用） */
const SNAP_QUATS: Quaternion[] = Array.from({ length: 24 }, (_, i) => quatOfRotation(i));

interface StickerEntry {
  mesh: Mesh;
  material: MeshBasicMaterial;
  base: Color;
  dim: number;
  flash: number;
}

interface CubieEntry {
  group: Group;
  grid: [number, number, number];
}

export class VirtualCubeView {
  readonly root = new Group();
  readonly body = new Group();
  private cubies = new Map<string, CubieEntry>();
  private stickers: StickerEntry[] = [];
  private tween = new TweenManager();
  private orientTweenActive = false;
  private restingQuat = new Quaternion();
  private demo: {
    active: boolean;
    phase: 'to' | 'hold1' | 'back' | 'hold2';
    t: number;
    from: Quaternion;
    to: Quaternion;
  } | null = null;
  private turn: {
    pivot: Group;
    axis: Vector3;
    angle: number;
    affected: CubieEntry[];
    quat: Quaternion;
  } | null = null;
  private arrow = new Group();
  private arrowMats: MeshBasicMaterial[] = [];
  private arrowTime = 0;
  private arrowVisible = false;
  private celebrateT = -1;
  private shakeT = -1;
  private shakeBase = new Vector3();
  private tempQ = new Quaternion();
  private tempV = new Vector3();

  constructor() {
    this.root.add(this.body);
    this.buildCube();
    this.buildArrow();
  }

  private buildCube(): void {
    const bodyGeo = new BoxGeometry(CUBIE, CUBIE, CUBIE);
    const bodyMat = new MeshStandardMaterial({
      color: 0x15171d,
      roughness: 0.42,
      metalness: 0.08,
    });
    // 圆角贴纸形状
    const shape = new Shape();
    const s = STICKER / 2;
    const r = STICKER * 0.18;
    shape.moveTo(-s + r, -s);
    shape.lineTo(s - r, -s);
    shape.quadraticCurveTo(s, -s, s, -s + r);
    shape.lineTo(s, s - r);
    shape.quadraticCurveTo(s, s, s - r, s);
    shape.lineTo(-s + r, s);
    shape.quadraticCurveTo(-s, s, -s, s - r);
    shape.lineTo(-s, -s + r);
    shape.quadraticCurveTo(-s, -s, -s + r, -s);
    const stickerGeo = new ShapeGeometry(shape);

    for (const slot of STICKER_SLOTS) {
      const key = vecKey(slot.pos);
      let cubie = this.cubies.get(key);
      if (!cubie) {
        const g = new Group();
        g.position.set(slot.pos[0] * STEP, slot.pos[1] * STEP, slot.pos[2] * STEP);
        const box = new Mesh(bodyGeo, bodyMat);
        box.castShadow = false;
        g.add(box);
        this.body.add(g);
        cubie = { group: g, grid: [slot.pos[0], slot.pos[1], slot.pos[2]] };
        this.cubies.set(key, cubie);
      }
      const material = new MeshBasicMaterial({ color: GRAY, toneMapped: false });
      const mesh = new Mesh(stickerGeo, material);
      const n = slot.normal;
      mesh.position.set(
        n[0] * (BODY_HALF + 0.0007),
        n[1] * (BODY_HALF + 0.0007),
        n[2] * (BODY_HALF + 0.0007),
      );
      mesh.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(n[0], n[1], n[2]));
      cubie.group.add(mesh);
      this.stickers[slot.index] = {
        mesh,
        material,
        base: new Color(GRAY),
        dim: 1,
        flash: 1,
      };
    }
    for (const st of this.stickers) this.applyStickerColor(st);
  }

  private applyStickerColor(st: StickerEntry): void {
    st.material.color.copy(st.base).multiplyScalar(st.dim * st.flash);
  }

  // ------------------------------------------------------------------
  // 贴纸
  // ------------------------------------------------------------------

  setStickerColor(slotIndex: number, color: CubeColor | null): void {
    const st = this.stickers[slotIndex];
    st.base.set(color ? COLOR_HEX[color] : GRAY);
    st.flash = 1;
    this.applyStickerColor(st);
  }

  setAllGray(): void {
    for (const st of this.stickers) {
      st.base.set(GRAY);
      st.dim = 1;
      st.flash = 1;
      this.applyStickerColor(st);
    }
    this.arrowVisible = false;
    this.arrow.visible = false;
    this.celebrateT = -1;
  }

  /** 采集点亮：变色 + 白闪 + 尺寸弹跳 */
  lightFace(slotIndices: readonly number[], colors: readonly (CubeColor | null)[]): void {
    for (let i = 0; i < slotIndices.length; i++) {
      const st = this.stickers[slotIndices[i]];
      st.base.set(colors[i] ? COLOR_HEX[colors[i]!] : GRAY);
      const mesh = st.mesh;
      const start = performance.now();
      this.tween.add({
        duration: 0.5,
        ease: Ease.outCubic,
        onUpdate: (t) => {
          st.flash = 1 + 0.9 * (1 - t);
          this.applyStickerColor(st);
          const pop = 1 + 0.3 * Math.sin(Math.PI * Math.min(t * 1.15, 1));
          mesh.scale.setScalar(pop);
        },
        onComplete: () => {
          st.flash = 1;
          this.applyStickerColor(st);
          mesh.scale.setScalar(1);
          void start;
        },
      });
    }
  }

  // ------------------------------------------------------------------
  // 呈现朝向
  // ------------------------------------------------------------------

  get presentation(): Quaternion {
    return this.restingQuat;
  }

  setOrientation(rotationIdx: number, animated = true, duration = 0.45): Promise<void> {
    this.stopDemoLoop();
    const target = quatOfRotation(rotationIdx);
    if (!animated) {
      this.restingQuat.copy(target);
      this.body.quaternion.copy(target);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const from = this.tempQ.copy(this.body.quaternion).clone();
      this.orientTweenActive = true;
      this.tween.add({
        duration,
        ease: Ease.inOutQuad,
        onUpdate: (t) => {
          this.body.quaternion.slerpQuaternions(from, target, t);
        },
        onComplete: () => {
          this.orientTweenActive = false;
          this.body.quaternion.copy(target);
          this.restingQuat.copy(target);
          resolve();
        },
      });
    });
  }

  /** 循环示范翻滚：到目标姿态 → 停 → 翻回 → 停 → 循环 */
  startDemoLoop(targetRotationIdx: number): void {
    const to = quatOfRotation(targetRotationIdx);
    this.demo = {
      active: true,
      phase: 'to',
      t: 0,
      from: this.body.quaternion.clone(),
      to,
    };
  }

  stopDemoLoop(): Promise<void> {
    if (!this.demo) return Promise.resolve();
    const target = this.demo.to;
    this.demo = null;
    // 平滑回到目标姿态（下次采集即在此姿态）
    return new Promise((resolve) => {
      const from = this.body.quaternion.clone();
      this.tween.add({
        duration: 0.35,
        ease: Ease.inOutQuad,
        onUpdate: (t) => this.body.quaternion.slerpQuaternions(from, target, t),
        onComplete: () => {
          this.body.quaternion.copy(target);
          this.restingQuat.copy(target);
          resolve();
        },
      });
    });
  }

  // ------------------------------------------------------------------
  // 层转动（跟随阶段）
  // ------------------------------------------------------------------

  get isTurning(): boolean {
    return this.turn !== null;
  }

  get isAnimating(): boolean {
    return this.turn !== null || this.orientTweenActive || this.demo !== null;
  }

  /**
   * 转动 move（标准系）对应的层；rg 为扫描基准旋转（局部→标准）。
   * reverse=true 时倒放（手动循环复位）。
   */
  turnLayer(move: Move, rg: number, duration: number, reverse = false): Promise<void> {
    if (this.turn) return Promise.resolve();
    const localAxis = rotateVec(invertRotation(rg), FACE_FRAME[move.face].n);
    const axis = new Vector3(localAxis[0], localAxis[1], localAxis[2]).normalize();
    const affected: CubieEntry[] = [];
    for (const c of this.cubies.values()) {
      if (c.grid[0] * localAxis[0] + c.grid[1] * localAxis[1] + c.grid[2] * localAxis[2] === 1) {
        affected.push(c);
      }
    }
    const pivot = new Group();
    this.body.add(pivot);
    for (const c of affected) pivot.attach(c.group);

    const angle = (-Math.PI / 2) * move.turns * (reverse ? -1 : 1);
    const quat = new Quaternion();
    this.turn = { pivot, axis, angle, affected, quat };
    const isDouble = move.turns === 2;

    return new Promise((resolve) => {
      this.tween.add({
        duration,
        ease: isDouble ? Ease.inOutQuad : Ease.outCubic,
        onUpdate: (t) => {
          this.turn?.pivot.quaternion.setFromAxisAngle(axis, angle * t);
        },
        onComplete: () => {
          this.finishTurn();
          resolve();
        },
      });
    });
  }

  private finishTurn(): void {
    const turn = this.turn;
    if (!turn) return;
    turn.pivot.quaternion.setFromAxisAngle(turn.axis, turn.angle);
    turn.pivot.updateMatrixWorld(true);
    for (const c of turn.affected) {
      this.body.attach(c.group);
      // 吸附到精确格位与 24 旋转群朝向，杜绝漂移
      c.group.position.set(
        Math.round(c.group.position.x / STEP) * STEP,
        Math.round(c.group.position.y / STEP) * STEP,
        Math.round(c.group.position.z / STEP) * STEP,
      );
      let bestQ = SNAP_QUATS[0];
      let bestDot = -2;
      for (const q of SNAP_QUATS) {
        const d = q.dot(c.group.quaternion);
        if (d > bestDot) {
          bestDot = d;
          bestQ = q;
        }
      }
      c.group.quaternion.copy(bestQ);
      c.grid = [
        Math.round(c.group.position.x / STEP),
        Math.round(c.group.position.y / STEP),
        Math.round(c.group.position.z / STEP),
      ];
    }
    this.body.remove(turn.pivot);
    this.turn = null;
  }

  // ------------------------------------------------------------------
  // 高亮与箭头
  // ------------------------------------------------------------------

  /** 高亮 move 的层（21 贴纸），压暗其余 */
  setLayerHighlight(move: Move, rg: number, on: boolean): void {
    const localAxis = rotateVec(invertRotation(rg), FACE_FRAME[move.face].n);
    const inLayer = new Set<Group>();
    for (const c of this.cubies.values()) {
      if (c.grid[0] * localAxis[0] + c.grid[1] * localAxis[1] + c.grid[2] * localAxis[2] === 1) {
        inLayer.add(c.group);
      }
    }
    for (const slot of STICKER_SLOTS) {
      const st = this.stickers[slot.index];
      const owner = this.cubieOf(slot.pos);
      const hit = owner ? inLayer.has(owner.group) : false;
      st.dim = on ? (hit ? 1.12 : 0.24) : 1;
      this.applyStickerColor(st);
    }
  }

  private cubieOf(pos: Vec3): CubieEntry | undefined {
    return this.cubies.get(vecKey(pos));
  }

  /** 在 move 层外侧贴弧形箭头（turns=1 顺 / 3 逆 / 2 半圈） */
  setArrow(move: Move, rg: number, visible: boolean): void {
    this.arrowVisible = visible;
    this.arrow.visible = visible;
    if (!visible) return;
    const localAxis = rotateVec(invertRotation(rg), FACE_FRAME[move.face].n);
    const n = new Vector3(localAxis[0], localAxis[1], localAxis[2]);

    // 弧面基：x 轴取与 n 垂直且尽量水平的方向
    const helper = Math.abs(n.y) > 0.9 ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0);
    const bx = new Vector3().crossVectors(helper, n).normalize();
    const by = new Vector3().crossVectors(n, bx).normalize();
    const m = new Matrix4().makeBasis(bx, by, n);
    this.arrow.quaternion.setFromRotationMatrix(m);
    this.arrow.position.set(
      n.x * (CUBE_EXTENT + 0.016),
      n.y * (CUBE_EXTENT + 0.016),
      n.z * (CUBE_EXTENT + 0.016),
    );
    // 箭头朝向：CW（顺时针）= -θ；turns=3 时反向
    const cw = move.turns !== 3;
    this.arrow.userData.cw = cw;
    this.applyArrowDirection();
  }

  private applyArrowDirection(): void {
    const cw = this.arrow.userData.cw !== false;
    const arcObj = this.arrow.children[0] as Mesh;
    const cone = this.arrow.children[1] as Mesh;
    const arc = 3.4; // 弧度
    // 圆环从 0 到 arc；锥体放在 CW 行进方向的"前端"
    const theta = cw ? 0 : arc;
    const r = 0.078;
    cone.position.set(r * Math.cos(theta), r * Math.sin(theta), 0);
    // CW 切向 = (sinθ, -cosθ)；CCW = (-sinθ, cosθ)
    const tx = cw ? Math.sin(theta) : -Math.sin(theta);
    const ty = cw ? -Math.cos(theta) : Math.cos(theta);
    const ang = Math.atan2(ty, tx);
    cone.rotation.set(0, 0, ang - Math.PI / 2);
    arcObj.rotation.z = 0;
  }

  private buildArrow(): void {
    const mat = new MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      toneMapped: false,
      side: DoubleSide,
      depthTest: true,
    });
    const mat2 = mat.clone();
    this.arrowMats = [mat, mat2];
    const torus = new Mesh(new TorusGeometry(0.078, 0.0058, 10, 48, 3.4), mat);
    const cone = new Mesh(new ConeGeometry(0.017, 0.046, 18), mat2);
    this.arrow.add(torus, cone);
    this.arrow.visible = false;
    this.arrow.renderOrder = 5;
    this.body.add(this.arrow);
  }

  // ------------------------------------------------------------------
  // 动效
  // ------------------------------------------------------------------

  /** 轻晃（重复面提醒） */
  shake(): void {
    this.shakeBase.copy(this.root.position);
    this.shakeT = 0;
  }

  startCelebrate(): void {
    this.celebrateT = 0;
  }

  stopCelebrate(): void {
    this.celebrateT = -1;
    for (const st of this.stickers) this.applyStickerColor(st);
  }

  update(dt: number): void {
    this.tween.update(dt);

    if (this.demo?.active) {
      const d = this.demo;
      d.t += dt;
      if (d.phase === 'to') {
        const t = Math.min(d.t / 0.55, 1);
        this.body.quaternion.slerpQuaternions(d.from, d.to, Ease.inOutQuad(t));
        if (t >= 1) {
          d.phase = 'hold1';
          d.t = 0;
        }
      } else if (d.phase === 'hold1') {
        if (d.t > 0.9) {
          d.phase = 'back';
          d.t = 0;
        }
      } else if (d.phase === 'back') {
        const t = Math.min(d.t / 0.55, 1);
        this.body.quaternion.slerpQuaternions(d.to, d.from, Ease.inOutQuad(t));
        if (t >= 1) {
          d.phase = 'hold2';
          d.t = 0;
        }
      } else if (d.phase === 'hold2') {
        if (d.t > 0.45) {
          d.phase = 'to';
          d.t = 0;
          d.from = this.body.quaternion.clone();
        }
      }
    }

    if (this.shakeT >= 0) {
      this.shakeT += dt;
      const t = this.shakeT;
      if (t > 0.6) {
        this.shakeT = -1;
        this.root.position.copy(this.shakeBase);
      } else {
        const decay = Math.exp(-t * 6);
        this.root.position.x = this.shakeBase.x + Math.sin(t * 46) * 0.013 * decay;
      }
    }

    if (this.arrowVisible) {
      this.arrowTime += dt;
      const pulse = 0.75 + 0.25 * Math.sin(this.arrowTime * 5.2);
      for (const m of this.arrowMats) m.opacity = pulse;
    }

    if (this.celebrateT >= 0) {
      this.celebrateT += dt;
      for (let i = 0; i < this.stickers.length; i++) {
        const st = this.stickers[i];
        const hue = (this.celebrateT * 0.22 + i / 54) % 1;
        st.material.color.setHSL(hue, 0.85, 0.6);
      }
    }
  }

  /** 相对 root 的局部点（调试/对位用） */
  localPoint(v: Vector3): Vector3 {
    return this.tempV.copy(v);
  }
}
