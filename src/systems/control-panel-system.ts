/**
 * ControlPanelSystem — 左手锚定控制面板（DESIGN §7）。
 *
 * UI 按 Meta《Designing for Hands》近场按钮规范重设计（2025 版）：
 * - 分层结构：底板（z=0）+ 每键独立浮起按钮。静息 z=5mm，hover 时键体
 *   朝手指抬起至 7.5mm，按下压回 1mm（穿过底板凹槽描边）—— 无触觉的
 *   手势点按以“连续反馈”补偿：Default → Hover(抬起+高亮+轻音) →
 *   Contact/Action(下沉+变色+音效) → Released(回弹)。
 * - 底板为每个键绘制凹槽描边与柔影，为键体的 z 向运动提供静止参照。
 * - 命中区为矩形碰撞（Meta：矩形优于圆形），多键命中取中心最近者；
 *   键间隙 ≥10mm（DESIGN §7.4），无相邻命中区重叠；命中外扩 3mm，
 *   手指穿进面板 30mm 深度内不丢按。
 * - 长按重扫 0.5s：环形进度紧贴圆键外缘；保持判定只看 xy 矩形与
 *   未抬过键面，穿透不取消，抬手或滑出才取消。
 * - 速度三键为相对调节（慢一点/常速/快一点，连点连调），标题栏显示
 *   当前倍速；锚定阻尼 λ=4（约 250ms 迟滞），按压期间降至 λ≈1.5
 *   （按压粘滞：指尖下的目标不游走）。
 *
 * 锚定/唤醒/收起/防误收起/两段式闭锁/教学逻辑与旧版一致：
 * - 跟手锚定 + 阻尼：目标 = 左腕 + 上偏 10cm（偏向头显），朝向头显
 *   （yaw 对准 + 俯仰倾向视线，7°–54°），
 *   指数平滑 λ≈10；手部追踪丢失静默隐藏，恢复即回。
 * - 唤醒：右手食指接近左手手背上方激活区（<6cm 展开）。激活点位于
 *   手背中心向拇指侧偏 3cm 处，面板整体向小指侧偏 3cm，两者错位 6cm，
 *   展开瞬间指尖不落在按钮阵列正下方；若指尖恰压在某键矩形内，该键
 *   预闭锁（复用 poke 闭锁），撤出后方可触发 —— 消除“展开即压键”。
 *   收起需右手同时远离激活区与面板本体（均 >13cm）。展开/收起带约
 *   200ms 透明度过渡。
 * - 两段式 poke：进入键面上方 14mm 即 hover，压至键面下方 3mm 触发；需抬过
 *   键面 8mm 或离开键矩形才能再次触发（按压/释放滞回，指尖抖动不重触发），
 *   深度穿透既不触发也不解锁。
 * - 首次教学：进入跟随阶段自动展开一次（5s 或首次点按约 0.8s 后收起）。
 *
 * 校准（scanning）阶段复用同一交互框架，但只显示两个显示开关：
 * 相机画面 / 日志面板（供真机排查掉帧来源）。开关只停渲染、不停采集
 * 与检测；校准面板不冻结魔方（不同于跟随面板展开即暂停示范）。
 */

import {
  CanvasTexture,
  Euler,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  createSystem,
} from '@iwsdk/core';
import {
  flowPhase,
  hudVisible,
  panelExpanded,
  viewfinderVisible,
  type FlowPhase,
} from '../app/state';
import {
  disableHandVisuals,
  makeHandSnapshot,
  sampleHand,
  stripHandVisualModels,
  type HandSnapshot,
} from '../app/hands';
import { Sfx } from '../app/sounds';
import { followFlow } from './follow-flow-system';

// ---------------------------------------------------------------------------
// 尺寸（米 / 毫米）。面板 176×106mm，内容边距 8mm，键间隙 ≥10mm。
// ---------------------------------------------------------------------------

const MM = 0.001;
const PANEL_W_M = 176 * MM;
const PANEL_H_M = 106 * MM;
const PX_PER_MM = 6; // 画布分辨率：6px/mm

/** 键体 z 位置（面板局部系，底板为 0） */
const BTN_REST_Z = 0.005;
const BTN_HOVER_Z = 0.0075;
const BTN_PRESS_Z = 0.001;
const Z_DAMPING = 18;

/** poke 判定（相对键静息面） */
const HOVER_APPROACH = 0.014; // 面上方 14mm 内进入 hover
const PENETRATE = 0.03; // 面下方 30mm 内仍算命中（手指穿进面板不丢按）
const PRESS_BELOW = 0.003; // 压至面下方 3mm 触发
const RELEASE_ABOVE = 0.008; // 抬过面 8mm 才解锁（与按压深度构成 11mm 滞回窗，指尖抖动不重触发）
const HOLD_ABOVE = 0.005; // 长按保持：抬过面 5mm 以内不视为松手
const HIT_PAD = 0.003; // 矩形命中外扩 3mm（键间隙 ≥10mm，仍无相邻重叠）

const EXPAND_DIST = 0.06;
/** 收起阈值：指尖需同时远离激活点与面板中心（防“伸手按按钮”途中误收起）。
 *  导出仅供离线校验（scripts/check-panel-ui.mts 用例 10）。 */
export const COLLAPSE_DIST = 0.13;
/** 触发点自中指掌骨向拇指侧偏移：与面板（向小指侧偏）拉开 6cm 错位，
 *  指尖触碰手背的位置不再位于按钮阵列正下方 */
const TRIGGER_THUMB_SHIFT = 0.03;
/** 面板自腕锚点向小指侧偏移：按钮阵列整体让离触发点 */
const PANEL_PINKY_SHIFT = 0.03;
const LONGPRESS_SEC = 0.5; // 长按确认时间（原 1s 减半）
const DAMPING = 4; // 跟手阻尼 λ：时间常数 ~250ms，迟滞感明显（原 10）
const PRESS_GLUE = 1.5; // 按压期间锚定阻尼降至 λ≈1.5，面板近似定住
const FADE_DAMPING = 15;

const FONT = '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif';

type BtnId =
  | 'speedDown'
  | 'speedNormal'
  | 'speedUp'
  | 'toManual'
  | 'toAuto'
  | 'prev'
  | 'next'
  | 'rescan'
  | 'scanCam'
  | 'scanLog';
type Layout = 'auto' | 'manual' | 'scan';

interface BtnSpec {
  id: BtnId;
  /** 面板局部中心（米） */
  x: number;
  y: number;
  /** 键体尺寸（米） */
  w: number;
  h: number;
  shape: 'rect' | 'circle';
  label: string;
  /** 标签字号（毫米） */
  labelMm: number;
  layouts: Layout[];
  /** 开关键：active（绿）= 开，键面右侧绘制 开/关 状态字 */
  toggle?: boolean;
}

/** 自动/手动/校准三套布局（毫米设计稿）。左右边缘均与内容区 ±80mm 对齐。
 *  导出仅供离线 UI 几何校验（scripts/check-panel-ui.mts）使用。 */
export const SPECS: BtnSpec[] = [
  { id: 'speedDown', x: -57 * MM, y: 18 * MM, w: 46 * MM, h: 30 * MM, shape: 'rect', label: '慢一点', labelMm: 9, layouts: ['auto'] },
  { id: 'speedNormal', x: 0, y: 18 * MM, w: 46 * MM, h: 30 * MM, shape: 'rect', label: '常速', labelMm: 10, layouts: ['auto'] },
  { id: 'speedUp', x: 57 * MM, y: 18 * MM, w: 46 * MM, h: 30 * MM, shape: 'rect', label: '快一点', labelMm: 9, layouts: ['auto'] },
  { id: 'prev', x: -43 * MM, y: 18 * MM, w: 74 * MM, h: 30 * MM, shape: 'rect', label: '◀ 上一步', labelMm: 8, layouts: ['manual'] },
  { id: 'next', x: 43 * MM, y: 18 * MM, w: 74 * MM, h: 30 * MM, shape: 'rect', label: '下一步 ▶', labelMm: 8, layouts: ['manual'] },
  { id: 'toManual', x: -25 * MM, y: -21 * MM, w: 110 * MM, h: 26 * MM, shape: 'rect', label: '切到手动', labelMm: 8.5, layouts: ['auto'] },
  { id: 'toAuto', x: -25 * MM, y: -21 * MM, w: 110 * MM, h: 26 * MM, shape: 'rect', label: '切到自动', labelMm: 8.5, layouts: ['manual'] },
  { id: 'rescan', x: 67 * MM, y: -21 * MM, w: 26 * MM, h: 26 * MM, shape: 'circle', label: '', labelMm: 0, layouts: ['auto', 'manual'] },
  { id: 'scanCam', x: 0, y: 18 * MM, w: 160 * MM, h: 28 * MM, shape: 'rect', label: '相机画面', labelMm: 8.5, layouts: ['scan'], toggle: true },
  { id: 'scanLog', x: 0, y: -21 * MM, w: 160 * MM, h: 28 * MM, shape: 'rect', label: '日志面板', labelMm: 8.5, layouts: ['scan'], toggle: true },
];

/** 底板凹槽外扩（柔影 + 描边的绘制余量，米） */
const SOCKET_PAD = 3 * MM;

// ---------------------------------------------------------------------------
// 画布绘制工具
// ---------------------------------------------------------------------------

const roundRectPath = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};

const fillRound = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
): void => {
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
};

/** 柔影：三层渐深圆角矩形叠加（不依赖 canvas filter，机端安全） */
const softShadow = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void => {
  fillRound(ctx, x - 1.4 * MM, y + 0.6 * MM, w + 2.8 * MM, h + 2.2 * MM, r + 1.4 * MM, 'rgba(0,0,0,0.10)');
  fillRound(ctx, x - 0.8 * MM, y + 0.9 * MM, w + 1.6 * MM, h + 1.4 * MM, r + 0.8 * MM, 'rgba(0,0,0,0.14)');
  fillRound(ctx, x - 0.3 * MM, y + 1.1 * MM, w + 0.6 * MM, h + 0.6 * MM, r + 0.3 * MM, 'rgba(0,0,0,0.20)');
};

// ---------------------------------------------------------------------------
// 浮起按钮
// ---------------------------------------------------------------------------

const C = {
  idle: 'rgba(43, 51, 66, 0.97)',
  hover: 'rgba(63, 76, 100, 0.97)',
  press: 'rgba(90, 130, 200, 0.95)',
  active: 'rgba(62, 148, 106, 0.97)',
  border: 'rgba(255,255,255,0.16)',
  borderHover: 'rgba(140, 200, 255, 0.9)',
  borderActive: 'rgba(190, 255, 220, 0.9)',
  text: '#f0f4fa',
  textDim: 'rgba(200,205,215,0.4)',
  ring: 'rgba(120, 235, 165, 0.95)',
  icon: 'rgba(235, 241, 250, 0.92)',
};

class PanelButton {
  readonly spec: BtnSpec;
  readonly mesh: Mesh;
  private readonly material: MeshBasicMaterial;
  private readonly texture: CanvasTexture;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly canvasW: number;
  private readonly canvasH: number;

  private z = BTN_REST_Z;
  private pulse = 0;
  /** 上次绘制的状态缓存（变化才重绘） */
  private drawn = { hover: false, pressed: false, active: false, disabled: false, ring: -1 };

  hover = false;
  pressed = false;
  active = false;
  disabled = false;
  ring = 0; // 长按进度 0..1
  dirty = true;

  constructor(spec: BtnSpec) {
    this.spec = spec;
    const pad = SOCKET_PAD;
    this.canvasW = Math.round((spec.w + pad * 2) / MM * PX_PER_MM);
    this.canvasH = Math.round((spec.h + pad * 2) / MM * PX_PER_MM);
    const canvas = document.createElement('canvas');
    canvas.width = this.canvasW;
    canvas.height = this.canvasH;
    this.ctx = canvas.getContext('2d')!;
    this.texture = new CanvasTexture(canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.material = new MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.mesh = new Mesh(new PlaneGeometry(spec.w + pad * 2, spec.h + pad * 2), this.material);
    this.mesh.renderOrder = 12;
    this.mesh.position.set(spec.x, spec.y, this.z);
  }

  /** hover 抬起 / 按下下沉的 z 向动画 + 激活回弹脉冲 */
  updateTransform(dt: number): void {
    const target = this.pressed ? BTN_PRESS_Z : this.hover ? BTN_HOVER_Z : BTN_REST_Z;
    this.z += (target - this.z) * (1 - Math.exp(-Z_DAMPING * dt));
    this.mesh.position.set(this.spec.x, this.spec.y, this.z);
    let scale = 1;
    if (this.pulse > 0) {
      this.pulse = Math.max(0, this.pulse - dt * 6);
      scale = 1 - 0.05 * Math.sin(this.pulse * Math.PI); // 轻微下压回弹
    }
    this.mesh.scale.setScalar(scale);
  }

  snapRest(): void {
    this.z = BTN_REST_Z;
    this.mesh.position.set(this.spec.x, this.spec.y, this.z);
    this.mesh.scale.setScalar(1);
    this.pulse = 0;
  }

  triggerPulse(): void {
    this.pulse = 1;
  }

  setOpacity(o: number): void {
    this.material.opacity = o;
  }

  /** 状态变化时重绘键面 */
  syncDraw(): void {
    const d = this.drawn;
    if (
      !this.dirty &&
      d.hover === this.hover &&
      d.pressed === this.pressed &&
      d.active === this.active &&
      d.disabled === this.disabled &&
      Math.abs(d.ring - this.ring) < 0.02
    ) {
      return;
    }
    this.dirty = false;
    d.hover = this.hover;
    d.pressed = this.pressed;
    d.active = this.active;
    d.disabled = this.disabled;
    d.ring = this.ring;
    this.draw();
  }

  private draw(): void {
    const { ctx, spec } = this;
    const W = this.canvasW;
    const H = this.canvasH;
    ctx.clearRect(0, 0, W, H);
    const padPx = SOCKET_PAD / MM * PX_PER_MM;
    const x = padPx;
    const y = padPx;
    const w = W - padPx * 2;
    const h = H - padPx * 2;

    if (spec.shape === 'circle') {
      this.drawCircle(x, y, w, h);
    } else {
      const fill = this.pressed ? C.press : this.active ? C.active : this.hover ? C.hover : C.idle;
      const radius = Math.min(w, h) * 0.18;
      fillRound(ctx, x, y, w, h, radius, fill);
      ctx.lineWidth = 1.6 * PX_PER_MM;
      ctx.strokeStyle = this.active ? C.borderActive : this.hover ? C.borderHover : C.border;
      roundRectPath(ctx, x + 0.8 * PX_PER_MM, y + 0.8 * PX_PER_MM, w - 1.6 * PX_PER_MM, h - 1.6 * PX_PER_MM, radius * 0.8);
      ctx.stroke();
      // 键帽顶缘高光
      ctx.lineWidth = 1 * PX_PER_MM;
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.beginPath();
      ctx.moveTo(x + radius + 2 * PX_PER_MM, y + 1.6 * PX_PER_MM);
      ctx.lineTo(x + w - radius - 2 * PX_PER_MM, y + 1.6 * PX_PER_MM);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${Math.round(spec.labelMm * PX_PER_MM)}px ${FONT}`;
      ctx.fillStyle = this.disabled ? C.textDim : C.text;
      ctx.fillText(spec.label, W / 2, H / 2 + 0.5 * PX_PER_MM);
      // 开关键：右侧 开/关 状态字（active 绿 = 开）
      if (spec.toggle) {
        ctx.textAlign = 'right';
        ctx.fillStyle = this.active ? C.ring : C.textDim;
        ctx.fillText(this.active ? '开' : '关', W - 4 * PX_PER_MM, H / 2 + 0.5 * PX_PER_MM);
      }
    }
    this.texture.needsUpdate = true;
  }

  /** 圆形重扫键：⟳ 图标（路径绘制，不依赖字形）+ 紧贴外缘的长按进度环 */
  private drawCircle(x: number, y: number, w: number, h: number): void {
    const { ctx } = this;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const r = Math.min(w, h) / 2;
    const fill = this.pressed ? C.press : this.hover ? C.hover : C.idle;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1.6 * PX_PER_MM;
    ctx.strokeStyle = this.hover ? C.borderHover : C.border;
    ctx.stroke();

    // ⟳ 图标：3/4 圆弧 + 箭头
    const ir = r * 0.52;
    ctx.beginPath();
    ctx.arc(cx, cy, ir, -Math.PI * 0.15, Math.PI * 1.35);
    ctx.lineWidth = Math.max(2, r * 0.16);
    ctx.lineCap = 'round';
    ctx.strokeStyle = C.icon;
    ctx.stroke();
    const ax = cx + ir * Math.cos(-Math.PI * 0.15);
    const ay = cy + ir * Math.sin(-Math.PI * 0.15);
    const ah = r * 0.3;
    ctx.beginPath();
    ctx.moveTo(ax - ah * 0.2, ay - ah);
    ctx.lineTo(ax + ah * 0.9, ay - ah * 0.15);
    ctx.lineTo(ax - ah * 0.75, ay + ah * 0.45);
    ctx.closePath();
    ctx.fillStyle = C.icon;
    ctx.fill();

    // 长按进度环：紧贴键外缘（半径 r+1.8mm，线宽 1.8mm，外缘 15.7mm ≤ 画布半宽 16mm）
    if (this.ring > 0.005) {
      const rr = r + 1.8 * PX_PER_MM;
      ctx.beginPath();
      ctx.arc(cx, cy, rr, -Math.PI / 2, -Math.PI / 2 + this.ring * Math.PI * 2);
      ctx.lineWidth = 1.8 * PX_PER_MM;
      ctx.lineCap = 'round';
      ctx.strokeStyle = C.ring;
      ctx.stroke();
    }
  }
}

// ---------------------------------------------------------------------------
// 系统
// ---------------------------------------------------------------------------

export class ControlPanelSystem extends createSystem({}) {
  private group = new Group();
  private baseCanvas!: HTMLCanvasElement;
  private baseCtx!: CanvasRenderingContext2D;
  private baseTexture!: CanvasTexture;
  private baseMaterial!: MeshBasicMaterial;
  private buttons: PanelButton[] = [];
  private byId = new Map<BtnId, PanelButton>();
  /** 当前布局可见的按钮（每帧重填，避免分配） */
  private visibleBtns: PanelButton[] = [];
  private leftHand: HandSnapshot = makeHandSnapshot();
  private rightHand: HandSnapshot = makeHandSnapshot();
  private expanded = false;
  private handLost = false;
  private everHadHands = false;
  private hoverBtn: BtnId | null = null;
  private pressedBtn: BtnId | null = null;
  private latched = new Set<BtnId>();
  private pressStart = 0;
  private longPressProgress = 0;
  private teachUntil = -1;
  private taught = false;
  private headPos = new Vector3();
  private panelTargetPos = new Vector3();
  private panelPos = new Vector3(0, 1.2, -0.45);
  private panelQuat = new Quaternion();
  private targetQuat = new Quaternion();
  private targetEuler = new Euler(0, 0, 0, 'YXZ');
  private tmpPos = new Vector3();
  private tmpDir = new Vector3();
  private upDir = new Vector3();
  private visible = false;
  private panelOpacity = 0;
  private lastBaseSig = '';
  private lastPhase: FlowPhase = 'idle';
  /** 本帧生效布局（refillVisible 计算，syncButtonStates 复用，离线脚本可驱动） */
  private layout: Layout = 'auto';

  init(): void {
    // 底板
    this.baseCanvas = document.createElement('canvas');
    this.baseCanvas.width = Math.round(PANEL_W_M / MM * PX_PER_MM);
    this.baseCanvas.height = Math.round(PANEL_H_M / MM * PX_PER_MM);
    this.baseCtx = this.baseCanvas.getContext('2d')!;
    this.baseTexture = new CanvasTexture(this.baseCanvas);
    this.baseTexture.colorSpace = SRGBColorSpace;
    this.baseMaterial = new MeshBasicMaterial({
      map: this.baseTexture,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const baseMesh = new Mesh(new PlaneGeometry(PANEL_W_M, PANEL_H_M), this.baseMaterial);
    baseMesh.renderOrder = 10;
    this.group.add(baseMesh);

    // 按钮
    for (const spec of SPECS) {
      const b = new PanelButton(spec);
      this.buttons.push(b);
      this.byId.set(spec.id, b);
      this.group.add(b.mesh);
    }

    this.group.visible = false;
    this.world.createTransformEntity(this.group);
    this.taught = localStorage.getItem('mf.panel.taught') === '1';
    // 本系统每帧采样双手，顺带承载手部视觉模型的禁用（详见 hands.ts 两个助手）
    disableHandVisuals(this.world);

    this.cleanupFuncs.push(
      flowPhase.subscribe((phase) => {
        if (phase === 'following' && !this.taught) {
          // 首次教学：自动展开一次
          this.teachUntil = 5;
          this.setExpanded(true, true);
          Sfx.play('pop', 0.6);
        }
      }),
    );
  }

  private setExpanded(v: boolean, teaching = false): void {
    if (this.expanded === v) return;
    this.expanded = v;
    // 校准阶段不向跟随系统广播：setPanelExpanded 会冻结魔方补间，
    // 校准面板无需冻结任何东西（基准锁定的转体动画要照常走）
    const p = flowPhase.peek();
    if (p === 'following' || p === 'celebrating') {
      panelExpanded.value = v;
      followFlow?.setPanelExpanded(v);
    }
    if (!teaching) {
      this.taught = true;
      localStorage.setItem('mf.panel.taught', '1');
    }
    if (!v) this.teachUntil = -1;
    this.hoverBtn = null;
    this.pressedBtn = null;
    this.longPressProgress = 0;
    this.latched.clear();
    for (const b of this.buttons) b.snapRest();
    if (v) this.armButtonsUnderFinger();
  }

  /** 展开闭锁：指尖若已压在某键矩形（XY 投影）内且接近键面，预闭锁该键，
   *  消除“展开即压键”；撤出矩形后方可正常点按（复用 poke 闭锁机制） */
  private armButtonsUnderFinger(): void {
    if (!this.rightHand.tracked) return;
    this.tmpPos.copy(this.rightHand.indexTip);
    this.group.worldToLocal(this.tmpPos);
    // z 上界放宽到 hover 窗口上方 3cm：接近途中（尚未入窗）的指尖同样闭锁
    const zArm = BTN_REST_Z + HOVER_APPROACH + 0.03;
    for (const b of this.buttons) {
      const s = b.spec;
      if (Math.abs(this.tmpPos.x - s.x) > s.w / 2 + HIT_PAD) continue;
      if (Math.abs(this.tmpPos.y - s.y) > s.h / 2 + HIT_PAD) continue;
      if (this.tmpPos.z > zArm) continue;
      this.latched.add(s.id);
    }
  }

  update(delta: number): void {
    stripHandVisualModels(this.world);
    const phase = flowPhase.peek();
    // 相位切换收起：进入/离开校准环节时收起，避免面板含义静默变化
    // （scanning→following 换键位；following→scanning 重扫由 activate 兜底）。
    // 教学期不收起 — 首次进 following 的教学展开先于本帧发生，收起会清掉 teachUntil
    if (phase !== this.lastPhase) {
      if (
        (phase === 'scanning' || this.lastPhase === 'scanning') &&
        this.expanded &&
        this.teachUntil < 0
      ) {
        this.setExpanded(false);
      }
      this.lastPhase = phase;
    }
    const inPanelPhase = phase !== 'idle';
    sampleHand(this.world, 'left', this.leftHand);
    sampleHand(this.world, 'right', this.rightHand);
    const leftTracked = this.leftHand.tracked;
    if (leftTracked || this.rightHand.tracked) this.everHadHands = true;
    // “手部丢失静默隐藏”仅对真机（本会话出现过手部输入）生效；
    // 桌面/模拟器无手部输入，展开时显示在调试固定位
    this.handLost = inPanelPhase && !leftTracked && this.everHadHands;

    if (!inPanelPhase) {
      this.visible = false;
      if (this.expanded) this.setExpanded(false);
      this.updateFade(delta);
      return;
    }

    // 头部位置
    this.player.head.getWorldPosition(this.headPos);

    if (leftTracked) {
      this.updateAnchoring(delta);
      this.updateProximity();
    } else {
      // 手部丢失：静默隐藏（保持展开状态），无手时给调试固定位
      this.updateKeyboardAnchor();
    }

    const celebrating = phase === 'celebrating';
    this.refillVisible(celebrating, phase);

    if (this.expanded && (leftTracked || !this.isHandInputActive())) {
      this.updatePoke(delta);
    }

    // 教学倒计时收起
    if (this.teachUntil > 0) {
      this.teachUntil -= delta;
      if (this.teachUntil <= 0) {
        this.teachUntil = -1;
        if (!this.proximityNear()) this.setExpanded(false);
        else this.teachUntil = 1.2; // 手还在附近，稍后再试
      }
    }

    this.visible = this.expanded && !this.handLost;
    this.updateFade(delta);
    this.syncButtonStates(delta, celebrating);
  }

  /** 当前布局可见按钮（校准=两开关 / 庆祝态仅保留重扫），同时同步 mesh.visible */
  private refillVisible(celebrating: boolean, phase: FlowPhase): void {
    this.layout =
      phase === 'scanning'
        ? 'scan'
        : celebrating
          ? 'auto'
          : (followFlow?.getState().mode ?? 'auto');
    this.visibleBtns.length = 0;
    for (const b of this.buttons) {
      const on = celebrating ? b.spec.id === 'rescan' : b.spec.layouts.includes(this.layout);
      b.mesh.visible = on && this.expanded;
      if (on) this.visibleBtns.push(b);
    }
  }

  private isHandInputActive(): boolean {
    return this.rightHand.tracked || this.leftHand.tracked;
  }

  /** 展开/收起的透明度过渡（λ≈15，约 200ms）；淡出完成前面板保持可渲染 */
  private updateFade(dt: number): void {
    const target = this.visible ? 1 : 0;
    if (this.panelOpacity === target) return;
    this.panelOpacity += (target - this.panelOpacity) * (1 - Math.exp(-FADE_DAMPING * dt));
    if (Math.abs(target - this.panelOpacity) < 0.005) this.panelOpacity = target;
    this.baseMaterial.opacity = this.panelOpacity;
    for (const b of this.buttons) b.setOpacity(this.panelOpacity);
    this.group.visible = this.panelOpacity > 0.01;
  }

  /** 跟手锚定 + 阻尼（λ≈10 指数平滑） */
  private updateAnchoring(dt: number): void {
    const wrist = this.leftHand.wrist;
    // 上偏 10cm：世界向上与朝头显方向的混合，偏视野内侧
    this.tmpDir.subVectors(this.headPos, wrist).normalize();
    this.upDir.set(0, 1, 0).addScaledVector(this.tmpDir, 0.45).normalize();
    this.panelTargetPos.copy(wrist).addScaledVector(this.upDir, 0.1).addScaledVector(this.tmpDir, 0.02)
      .addScaledVector(this.leftHand.sideAxis, PANEL_PINKY_SHIFT);
    // lookAt 头显（面板朝 +Z）：yaw 对准 + 俯仰倾向视线（7°–54° 夹角内便于阅读）
    const dx = this.headPos.x - this.panelTargetPos.x;
    const dy = this.headPos.y - this.panelTargetPos.y;
    const dz = this.headPos.z - this.panelTargetPos.z;
    const yaw = Math.atan2(dx, dz);
    const pitch = Math.min(Math.max(Math.atan2(dy, Math.hypot(dx, dz)), 0.12), 0.95);
    this.targetEuler.set(-pitch, yaw, 0, 'YXZ');
    this.targetQuat.setFromEuler(this.targetEuler);

    // 按压期间锚定近乎冻结（按压粘滞）：指尖下的目标不游走，长按不易断
    const lambda = this.pressedBtn !== null ? PRESS_GLUE : DAMPING;
    const alpha = 1 - Math.exp(-lambda * dt);
    this.panelPos.lerp(this.panelTargetPos, alpha);
    this.panelQuat.slerp(this.targetQuat, alpha);
    this.group.position.copy(this.panelPos);
    this.group.quaternion.copy(this.panelQuat);
  }

  /** 无手（桌面/模拟器）时固定在用户左前下方，朝向头显 */
  private updateKeyboardAnchor(): void {
    this.panelTargetPos.set(
      this.headPos.x - 0.32,
      Math.max(this.headPos.y - 0.3, 0.9),
      this.headPos.z - 0.28,
    );
    const dx = this.headPos.x - this.panelTargetPos.x;
    const dy = this.headPos.y - this.panelTargetPos.y;
    const dz = this.headPos.z - this.panelTargetPos.z;
    const yaw = Math.atan2(dx, dz);
    const pitch = Math.min(Math.max(Math.atan2(dy, Math.hypot(dx, dz)), 0.12), 0.95);
    this.targetEuler.set(-pitch, yaw, 0, 'YXZ');
    this.targetQuat.setFromEuler(this.targetEuler);
    this.panelPos.lerp(this.panelTargetPos, 0.12);
    this.panelQuat.slerp(this.targetQuat, 0.12);
    this.group.position.copy(this.panelPos);
    this.group.quaternion.copy(this.panelQuat);
  }

  /** 激活区：左手手背中心向拇指侧偏 3cm、沿手背法向外浮 5cm */
  private activationCenter(out: Vector3): Vector3 {
    return out
      .copy(this.leftHand.middleMC)
      .addScaledVector(this.leftHand.sideAxis, -TRIGGER_THUMB_SHIFT)
      .addScaledVector(this.leftHand.backNormal, 0.05);
  }

  private proximityNear(): boolean {
    if (!this.rightHand.tracked) return false;
    this.activationCenter(this.tmpPos);
    return this.rightHand.indexTip.distanceTo(this.tmpPos) < EXPAND_DIST + 0.02;
  }

  private updateProximity(): void {
    if (!this.rightHand.tracked) return;
    this.activationCenter(this.tmpPos);
    const distAct = this.rightHand.indexTip.distanceTo(this.tmpPos);
    if (!this.expanded) {
      if (distAct < EXPAND_DIST) {
        this.setExpanded(true);
        Sfx.play('pop', 0.5);
      }
      return;
    }
    if (this.teachUntil >= 0) return; // 教学展开期间不因手部位置自动收起
    // 收起：右手需同时远离激活区与面板本体，避免“伸手去按按钮”途中误收起
    const distPanel = this.rightHand.indexTip.distanceTo(this.panelPos);
    if (distAct > COLLAPSE_DIST && distPanel > COLLAPSE_DIST) {
      this.setExpanded(false);
    }
  }

  /** 两段式 poke + 长按（命中判定基于键矩形 + 相对键静息面的 z 窗口） */
  private updatePoke(dt: number): void {
    if (!this.rightHand.tracked) {
      if (this.pressedBtn) this.pressedBtn = null;
      this.hoverBtn = null;
      this.longPressProgress = 0;
      return;
    }
    // 指尖 → 面板局部坐标（面板面朝 +Z）
    this.tmpPos.copy(this.rightHand.indexTip);
    this.group.worldToLocal(this.tmpPos);
    const lx = this.tmpPos.x;
    const ly = this.tmpPos.y;
    const lz = this.tmpPos.z;

    // 矩形命中 + 中心最近者（键间隙 ≥10mm，HIT_PAD 1.5mm 不会相邻重叠）
    let hit: PanelButton | null = null;
    let bestD = Infinity;
    for (const b of this.visibleBtns) {
      const s = b.spec;
      if (Math.abs(lx - s.x) > s.w / 2 + HIT_PAD) continue;
      if (Math.abs(ly - s.y) > s.h / 2 + HIT_PAD) continue;
      const rel = lz - BTN_REST_Z;
      if (rel > HOVER_APPROACH || rel < -PENETRATE) continue;
      const d = (lx - s.x) * (lx - s.x) + (ly - s.y) * (ly - s.y);
      if (d < bestD) {
        bestD = d;
        hit = b;
      }
    }

    const newHoverId = hit !== null ? hit.spec.id : null;
    if (newHoverId !== this.hoverBtn) {
      this.hoverBtn = newHoverId;
      if (newHoverId !== null) Sfx.play('tick', 0.22);
    }

    // 触发：压至键面下方且未闭锁
    if (
      hit !== null &&
      this.pressedBtn === null &&
      lz <= BTN_REST_Z - PRESS_BELOW &&
      !this.latched.has(hit.spec.id)
    ) {
      this.pressedBtn = hit.spec.id;
      this.pressStart = 0;
      this.latched.add(hit.spec.id);
      // 切换模式的两个键占据同一位置：把对面也闭锁，防止布局切换后
      // 指尖未撤回时立刻误触发反向切换（来回翻转）
      if (hit.spec.id === 'toManual') this.latched.add('toAuto');
      else if (hit.spec.id === 'toAuto') this.latched.add('toManual');
      hit.triggerPulse();
      if (hit.spec.id !== 'rescan') {
        this.activate(hit.spec.id);
      }
    }

    // 长按重扫进度：保持判定只看 xy 矩形 + 未抬过键面，与穿透深度解耦
    if (this.pressedBtn === 'rescan') {
      const rs = this.byId.get('rescan')!.spec;
      const overRescan =
        Math.abs(lx - rs.x) <= rs.w / 2 + HIT_PAD && Math.abs(ly - rs.y) <= rs.h / 2 + HIT_PAD;
      const holding = overRescan && lz <= BTN_REST_Z + HOLD_ABOVE;
      if (holding) {
        this.pressStart += dt;
        this.longPressProgress = Math.min(this.pressStart / LONGPRESS_SEC, 1);
        if (this.longPressProgress >= 1) {
          this.longPressProgress = 0;
          this.pressedBtn = null;
          this.activate('rescan');
        }
      } else {
        // 松手取消
        this.pressedBtn = null;
        this.longPressProgress = 0;
        this.latched.delete('rescan');
      }
    } else {
      this.longPressProgress = 0;
    }

    // 解锁：抬过释放阈值或离开键矩形（遍历全部键，含布局切换后不可见的历史闭锁）。
    // 深度穿透不解锁 — 与长按保持判定同理，面板锚定追赶指尖的滞后不构成重触发路径
    for (const b of this.buttons) {
      const id = b.spec.id;
      if (!this.latched.has(id)) continue;
      if (id === 'rescan' && this.pressedBtn === 'rescan') continue;
      const s = b.spec;
      const inRect =
        Math.abs(lx - s.x) <= s.w / 2 + HIT_PAD && Math.abs(ly - s.y) <= s.h / 2 + HIT_PAD;
      if (!inRect || lz > BTN_REST_Z + RELEASE_ABOVE) {
        this.latched.delete(id);
        if (this.pressedBtn === id) {
          this.pressedBtn = null;
        }
      }
    }
  }

  private activate(id: BtnId): void {
    const flow = followFlow;
    if (!flow) return;
    // 教学期首次点按：短暂展示反馈后收起（头注释约定的“首次点按后收起”）
    if (this.teachUntil > 0.8) this.teachUntil = 0.8;
    switch (id) {
      case 'speedDown':
        flow.speedStep(-1);
        break;
      case 'speedUp':
        flow.speedStep(1);
        break;
      case 'speedNormal':
        if (flow.getState().speed === 1) {
          Sfx.play('tick', 0.4); // 已是常速：轻反馈，避免“没按上”的错觉
        } else {
          flow.speedReset();
        }
        break;
      case 'toManual':
        flow.setMode('manual');
        break;
      case 'toAuto':
        flow.setMode('auto');
        break;
      case 'prev':
        flow.prev();
        break;
      case 'next':
        flow.next();
        break;
      case 'rescan':
        Sfx.play('go', 0.8);
        this.setExpanded(false);
        flow.requestRescan();
        break;
      case 'scanCam':
        viewfinderVisible.value = !viewfinderVisible.peek();
        break;
      case 'scanLog':
        hudVisible.value = !hudVisible.peek();
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------------
  // 状态同步与绘制
  // ------------------------------------------------------------------

  private syncButtonStates(dt: number, celebrating: boolean): void {
    const st = followFlow?.getState();
    const mode = this.layout; // refillVisible 已按阶段算好（扫描期不看跟随状态）
    const rescan = this.byId.get('rescan')!;
    rescan.ring = this.longPressProgress;

    for (const b of this.buttons) {
      const id = b.spec.id;
      b.hover = this.hoverBtn === id;
      b.pressed = this.pressedBtn === id;
      const isSpeed = id.startsWith('speed');
      b.active =
        (id === 'speedNormal' && st !== undefined && st.speed === 1) ||
        (id === 'scanCam' && viewfinderVisible.peek()) ||
        (id === 'scanLog' && hudVisible.peek());
      b.disabled =
        celebrating ||
        (id === 'prev' && st !== undefined && st.canPrev === false) ||
        (isSpeed && mode !== 'auto');
      b.updateTransform(dt);
      b.syncDraw();
    }

    // 底板：模式/庆祝/教学变化时重绘（标题 + 凹槽 + 柔影 + 圆键标签）
    const teaching = this.teachUntil >= 0;
    const factor = st?.speed ?? 1;
    const sig = `${mode}|${celebrating ? 1 : 0}|${teaching ? 1 : 0}|${factor}`;
    if (sig !== this.lastBaseSig) {
      this.lastBaseSig = sig;
      this.drawBase(mode, celebrating, teaching, factor);
    }
  }

  private drawBase(mode: Layout, celebrating: boolean, teaching: boolean, factor: number): void {
    const ctx = this.baseCtx;
    const W = this.baseCanvas.width;
    const H = this.baseCanvas.height;
    ctx.clearRect(0, 0, W, H);
    const px = (v: number): number => v * PX_PER_MM; // 毫米 → px

    // 面板底：圆角深色玻璃
    const r = px(10);
    fillRound(ctx, 0, 0, W, H, r, 'rgba(16, 19, 26, 0.92)');
    ctx.lineWidth = px(0.6);
    roundRectPath(ctx, px(0.4), px(0.4), W - px(0.8), H - px(0.8), r * 0.9);
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.stroke();

    // 顶部标题
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `500 ${Math.round(px(6))}px ${FONT}`;
    ctx.fillStyle = 'rgba(220, 228, 240, 0.55)';
    const speedTxt = `自动播放 · ${factor}×`;
    const caption = celebrating
      ? '长按 ⟳ 重新扫描'
      : teaching
        ? '右手食指靠近按钮点按'
        : mode === 'scan'
          ? '校准 · 显示设置'
          : mode === 'auto'
            ? speedTxt
            : '手动模式';
    ctx.fillText(caption, W / 2, H / 2 - px(41)); // 面板 y=+41mm（画布 y 向下需翻转）

    // 每个可见键：凹槽描边 + 柔影（静息参照框，衬托键体 z 向运动）
    for (const b of this.visibleBtns) {
      const s = b.spec;
      const cx = W / 2 + s.x / MM * PX_PER_MM;
      const cy = H / 2 - s.y / MM * PX_PER_MM;
      if (s.shape === 'circle') {
        const rPx = (s.w / 2) * PX_PER_MM;
        for (let i = 3; i >= 1; i--) {
          ctx.beginPath();
          ctx.arc(cx, cy + px(0.4 * i), rPx + px(0.5 * i), 0, Math.PI * 2);
          ctx.fillStyle = `rgba(0,0,0,${0.05 * (4 - i)})`;
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(cx, cy, rPx + px(0.6), 0, Math.PI * 2);
        ctx.lineWidth = px(0.5);
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.stroke();
        // 圆键下方小标签
        ctx.font = `500 ${Math.round(px(4.2))}px ${FONT}`;
        ctx.fillStyle = 'rgba(220, 228, 240, 0.45)';
        ctx.fillText('长按重扫', cx, cy + rPx + px(7));
      } else {
        const wPx = s.w * PX_PER_MM;
        const hPx = s.h * PX_PER_MM;
        const x = cx - wPx / 2;
        const y = cy - hPx / 2;
        const rr = Math.min(wPx, hPx) * 0.18;
        softShadow(ctx, x, y, wPx, hPx, rr);
        roundRectPath(ctx, x - px(0.5), y - px(0.5), wPx + px(1), hPx + px(1), rr);
        ctx.lineWidth = px(0.5);
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.stroke();
      }
    }

    this.baseTexture.needsUpdate = true;
  }

  /** 键盘调试：手动展开/收起 */
  debugToggle(): void {
    this.setExpanded(!this.expanded);
    if (this.expanded) this.updateKeyboardAnchor();
  }

  get isExpanded(): boolean {
    return this.expanded;
  }
}
