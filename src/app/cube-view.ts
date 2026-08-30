/**
 * 虚拟魔方 3D 视图 — 贯穿扫描与跟随两阶段的同一个魔方。
 *
 * 层级：root(位置/缩放/摇晃 + 庆祝舞蹈自转) → tilt(步骤演示倾斜 + 舞蹈蹦跳)
 * → body(呈现朝向 + 舞蹈压扁伸展) → pivot(临时层旋转) / cubies。
 * 贴纸颜色只在扫描采集时写入；跟随阶段的转动只做网格物理旋转，
 * 转完吸附到精确整数格位（24 旋转群），无累积漂移、无需重新贴色。
 * 庆祝舞蹈只写 root.rotation / tilt.position / body.scale，保持还原态纯色不变。
 */

import {
  BoxGeometry,
  Color,
  ConeGeometry,
  DoubleSide,
  Euler,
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
import { CubeDance } from './cube-dance';
import { Ease, TweenManager, type TweenHandle } from './tween';
import { STEP_TILT_DURATION, stepTiltOf } from '../lib/follow/step-tilt';

const CUBIE = 0.0548; // 单个块边长（米）
const GAP = 0.0016; // 块间缝隙
const STEP = CUBIE + GAP;
const STICKER = 0.0452;
const BODY_HALF = CUBIE / 2;
export const CUBE_EXTENT = STEP * 1.5; // 半边长（含缝）

// 箭头尺寸：环半径大于 CUBE_EXTENT，背面步骤的弧段能露出魔方轮廓外被看到
const ARROW_RADIUS = 0.112;
const ARROW_TUBE = 0.0075;
const ARROW_CONE_R = 0.021;
const ARROW_CONE_H = 0.056;
const ARROW_OFFSET = 0.05; // 箭头离面间隙（米）
const ARROW_ARC = 3.4; // 弧长（弧度）：纯方向指示，不随 90°/180° 变化
// 180° 双箭头沿旋转轴（面法向）错开 ±GAP：近/远环离面约 2.0cm / 8.0cm
const ARROW_PAIR_GAP = 0.03;
const ARROW_PAIR_SCALE_NEAR = 0.85; // 近环缩放
const ARROW_PAIR_SCALE_FAR = ARROW_PAIR_SCALE_NEAR * 1.2; // 远环整体放大 1.2 倍

/** 180° 转动拆成两个 90° 之间的停顿秒数（让玩家看清中间态） */
const DOUBLE_TURN_PAUSE = 0.18;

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
  /** 当前格位（层转动后随 finishTurn 更新） */
  grid: [number, number, number];
  /** 初始格位（build 时确定，重置复位用，永不变更） */
  home: readonly [number, number, number];
}

/** 一支弧形箭头（环 + 锥头）；180° 步骤并排显示两支 */
interface ArrowUnit {
  group: Group;
  cone: Mesh;
}

export class VirtualCubeView {
  readonly root = new Group();
  /** 步骤演示倾斜层：仅 setStepTilt / hardReset 写 */
  readonly tilt = new Group();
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
  /** 常驻两支弧单元，按步骤 turns 显隐（零分配） */
  readonly arrowUnits: ArrowUnit[] = [];
  private arrowMats: MeshBasicMaterial[] = [];
  private tiltTween: TweenHandle | null = null;
  private tiltFromQ = new Quaternion();
  private tiltTargetQ = new Quaternion();
  private tiltEuler = new Euler();
  private arrowTime = 0;
  private arrowVisible = false;
  private dance: CubeDance;
  /** 面板呼出冻结（含舞蹈，与补间同语义） */
  private paused = false;
  private shakeT = -1;
  private shakeBase = new Vector3();
  private tempQ = new Quaternion();
  private tempV = new Vector3();

  constructor() {
    this.tilt.name = 'StepTilt';
    this.root.add(this.tilt);
    this.tilt.add(this.body);
    this.dance = new CubeDance(this.root, this.tilt, this.body);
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
        cubie = {
          group: g,
          grid: [slot.pos[0], slot.pos[1], slot.pos[2]],
          home: [slot.pos[0], slot.pos[1], slot.pos[2]],
        };
        this.cubies.set(key, cubie);
      }
      const material = new MeshBasicMaterial({
        color: GRAY,
        toneMapped: false,
        side: DoubleSide,
      });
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
    this.dance.stop();
  }

  /**
   * 彻底重置（重新扫描入口）：取消在飞的层转动 / 示范翻滚 / 朝向补间，
   * 所有块回初始格位与朝向，贴纸全部回灰。
   *
   * 不做这一步的话，重置时在飞的层转动会在之后落地（finishTurn 把一层块
   * 吸附到转过的格位），而扫描采集是按「槽位下标」点亮贴纸的 —— 块已不在
   * 原位，点亮就会落到错误的面上：正面一半亮、一半灰。
   */
  hardReset(): void {
    const turn = this.turn;
    if (turn) {
      // 先把 pivot 转角清零，受影响的块以原姿态归还 body（消除中途旋转）
      turn.pivot.quaternion.identity();
      turn.pivot.updateMatrixWorld(true);
      for (const c of turn.affected) this.body.attach(c.group);
      this.body.remove(turn.pivot);
      this.turn = null;
    }
    // 取消全部补间：层转动/朝向补间的 onComplete 从此不再触发（Promise 不 resolve）
    this.tween.cancelAll();
    this.tiltTween = null; // cancelAll 已回收句柄，引用作废；归零态以此处为权威
    this.dance.stop(); // 庆祝舞姿归零（与 stopCelebrate 双保险，幂等）
    this.tilt.quaternion.identity();
    this.demo = null;
    this.orientTweenActive = false;
    this.body.quaternion.identity();
    this.restingQuat.identity();
    for (const c of this.cubies.values()) {
      c.group.position.set(c.home[0] * STEP, c.home[1] * STEP, c.home[2] * STEP);
      c.group.quaternion.identity();
      c.grid = [c.home[0], c.home[1], c.home[2]];
    }
    this.setAllGray();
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
   * turns=2（180°）拆成「90° → 短暂停顿 → 90°」，让玩家看清每一步。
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

    // turns=3 表示逆 90°：动画走最短路径（反向 90°），而不是顺时针实转 270°
    let quarters = move.turns * (reverse ? -1 : 1);
    if (quarters === 3) quarters = -1;
    else if (quarters === -3) quarters = 1;
    const angle = (-Math.PI / 2) * quarters;
    const quat = new Quaternion();
    this.turn = { pivot, axis, angle, affected, quat };
    const isDouble = move.turns === 2;

    return new Promise((resolve) => {
      if (!isDouble) {
        this.tween.add({
          duration,
          ease: Ease.outCubic,
          onUpdate: (t) => {
            this.turn?.pivot.quaternion.setFromAxisAngle(axis, angle * t);
          },
          onComplete: () => {
            this.finishTurn();
            resolve();
          },
        });
        return;
      }

      // 180°：第一段 90° → 停顿 → 第二段 90°（总时长 = duration + 停顿）
      const half = angle / 2;
      const halfDuration = duration / 2;
      const playSecondHalf = (): void => {
        this.tween.add({
          duration: halfDuration,
          ease: Ease.inOutQuad,
          onUpdate: (t) => {
            this.turn?.pivot.quaternion.setFromAxisAngle(axis, half + half * t);
          },
          onComplete: () => {
            this.finishTurn();
            resolve();
          },
        });
      };
      this.tween.add({
        duration: halfDuration,
        ease: Ease.inOutQuad,
        onUpdate: (t) => {
          this.turn?.pivot.quaternion.setFromAxisAngle(axis, half * t);
        },
        onComplete: () => {
          this.tween.add({
            duration: DOUBLE_TURN_PAUSE,
            onUpdate: () => {},
            onComplete: playSecondHalf,
          });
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
      // 四元数 q 与 -q 表示同一朝向，但 q.dot(-q) = -1；这里必须取绝对值，
      // 否则累积符号为负的 cubie 会被吸附到错误朝向，贴纸法线朝内 → 被背面剔除 → "色块消失"。
      let bestQ = SNAP_QUATS[0];
      let bestDot = -1;
      for (const q of SNAP_QUATS) {
        const d = Math.abs(q.dot(c.group.quaternion));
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
      st.dim = on ? (hit ? 1.12 : 0.85) : 1;
      this.applyStickerColor(st);
    }
  }

  private cubieOf(pos: Vec3): CubieEntry | undefined {
    return this.cubies.get(vecKey(pos));
  }

  /** 在 move 层外侧贴弧形箭头（turns=1 顺 / 3 逆 / 2 半圈=双平行箭头） */
  setArrow(move: Move, rg: number, visible: boolean): void {
    this.arrowVisible = visible;
    this.arrow.visible = visible;
    if (!visible) return;
    const localAxis = rotateVec(invertRotation(rg), FACE_FRAME[move.face].n);
    const n = new Vector3(localAxis[0], localAxis[1], localAxis[2]);

    // 弧面基：x 轴取与 n 垂直且尽量水平的方向（局部 z 轴 = n = 旋转轴）
    const helper = Math.abs(n.y) > 0.9 ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0);
    const bx = new Vector3().crossVectors(helper, n).normalize();
    const by = new Vector3().crossVectors(n, bx).normalize();
    const m = new Matrix4().makeBasis(bx, by, n);
    this.arrow.quaternion.setFromRotationMatrix(m);
    this.arrow.position.set(
      n.x * (CUBE_EXTENT + ARROW_OFFSET),
      n.y * (CUBE_EXTENT + ARROW_OFFSET),
      n.z * (CUBE_EXTENT + ARROW_OFFSET),
    );
    // 箭头朝向：CW（顺时针）；turns=3 时反向。180° 双箭头同向（半圈无顺逆差异）
    const cw = move.turns !== 3;
    const double = move.turns === 2;
    for (let i = 0; i < this.arrowUnits.length; i++) {
      const unit = this.arrowUnits[i];
      unit.group.visible = double || i === 0;
      // 180° 双箭头共轴：都绕面法向 n（局部 z 轴）旋转，i=0 近环、i=1 远环（放大 1.2 倍）
      unit.group.position.set(0, 0, double ? (i * 2 - 1) * ARROW_PAIR_GAP : 0);
      unit.group.scale.setScalar(double ? (i === 1 ? ARROW_PAIR_SCALE_FAR : ARROW_PAIR_SCALE_NEAR) : 1);
      this.applyArrowDirection(unit, cw);
    }
  }

  private applyArrowDirection(unit: ArrowUnit, cw: boolean): void {
    // 圆环从 0 到 ARROW_ARC；锥体放在行进方向的"前端"
    const theta = cw ? 0 : ARROW_ARC;
    unit.cone.position.set(ARROW_RADIUS * Math.cos(theta), ARROW_RADIUS * Math.sin(theta), 0);
    // CW 切向 = (sinθ, -cosθ)；CCW = (-sinθ, cosθ)
    const tx = cw ? Math.sin(theta) : -Math.sin(theta);
    const ty = cw ? -Math.cos(theta) : Math.cos(theta);
    const ang = Math.atan2(ty, tx);
    unit.cone.rotation.set(0, 0, ang - Math.PI / 2);
  }

  private buildArrow(): void {
    for (let i = 0; i < 2; i++) {
      const mat = new MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        toneMapped: false,
        side: DoubleSide,
        depthTest: true,
      });
      const group = new Group();
      group.visible = false;
      const torus = new Mesh(new TorusGeometry(ARROW_RADIUS, ARROW_TUBE, 10, 48, ARROW_ARC), mat);
      const cone = new Mesh(new ConeGeometry(ARROW_CONE_R, ARROW_CONE_H, 18), mat);
      group.add(torus, cone);
      this.arrow.add(group);
      this.arrowUnits.push({ group, cone });
      this.arrowMats.push(mat);
    }
    this.arrow.visible = false;
    this.arrow.renderOrder = 5;
    this.body.add(this.arrow);
  }

  // ------------------------------------------------------------------
  // 步骤演示整体倾斜
  // ------------------------------------------------------------------

  /**
   * 按步骤目标面小幅旋转整个魔方，露出该面与箭头。映射与 rg 无关：
   * 倾斜层在 body 外（呈现系），步骤面法向恒为标准系法向（见 step-tilt.ts）。
   * 纯视觉：不返回 Promise、不计入 isAnimating，绝不阻塞步骤推进。
   */
  setStepTilt(move: Move | null, animated = true): void {
    const { x, y } = stepTiltOf(move);
    this.tiltTargetQ.setFromEuler(this.tiltEuler.set(x, y, 0));
    this.tiltTween?.cancel(); // 单句柄作废（不能 cancelAll，会杀在飞层转动）
    this.tiltTween = null;
    if (!animated || this.tilt.quaternion.angleTo(this.tiltTargetQ) < 1e-3) {
      this.tilt.quaternion.copy(this.tiltTargetQ);
      return;
    }
    const from = this.tiltFromQ.copy(this.tilt.quaternion); // 重入从当前值续走
    this.tiltTween = this.tween.add({
      duration: STEP_TILT_DURATION,
      ease: Ease.inOutQuad,
      onUpdate: (t) => {
        this.tilt.quaternion.slerpQuaternions(from, this.tiltTargetQ, t);
      },
    });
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
    this.dance.start();
  }

  /** 暂停/恢复补间与庆祝舞蹈（跟随面板呼出/收起驱动） */
  setPaused(v: boolean): void {
    this.paused = v;
    this.tween.setPaused(v);
  }

  stopCelebrate(): void {
    this.dance.stop();
    // 庆祝期间无人写颜色，此处循环是零成本安全网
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

    if (this.dance.active && !this.paused) this.dance.update(dt);
  }

  /** 相对 root 的局部点（调试/对位用） */
  localPoint(v: Vector3): Vector3 {
    return this.tempV.copy(v);
  }
}
