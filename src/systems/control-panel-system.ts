/**
 * ControlPanelSystem — 左手锚定控制面板（DESIGN §7）。
 *
 * - 跟手锚定 + 阻尼：目标 = 左腕 + 上偏 15cm（偏向头显），lookAt 头显，
 *   指数平滑 λ≈10；手部追踪丢失静默隐藏，恢复即回。
 * - 唤醒：右手食指接近左手手背上方激活区（<5cm 展开，>10cm 收起迟滞）。
 * - 两段式 poke：靠近(<4cm)进入 hover（高亮放大）→ 前推(≤1.8cm)触发；
 *   需撤回 (>2.6cm) 才能再次触发，防误触。
 * - 长按重新扫描 1s（环形进度），中途松手取消。
 * - 双模式双面板：自动=速度三档+切手动+重扫；手动=上/下一步+切自动+重扫。
 * - 首次教学：进入跟随阶段自动展开一次（5s 或首次点按后收起）。
 */

import {
  CanvasTexture,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  createSystem,
} from '@iwsdk/core';
import { flowPhase, panelExpanded } from '../app/state';
import { makeHandSnapshot, sampleHand, type HandSnapshot } from '../app/hands';
import { Sfx } from '../app/sounds';
import { followFlow } from './follow-flow-system';

const PANEL_W_M = 0.168;
const PANEL_H_M = 0.1;
const CANVAS_W = 560;
const CANVAS_H = 336;
const HOVER_DEPTH = 0.04;
const PRESS_DEPTH = 0.018;
const RELEASE_DEPTH = 0.026;
const EXPAND_DIST = 0.05;
const COLLAPSE_DIST = 0.1;
const LONGPRESS_SEC = 1.0;
const DAMPING = 10;

type BtnId = 'speed0' | 'speed1' | 'speed2' | 'toManual' | 'toAuto' | 'prev' | 'next' | 'rescan';

interface Btn {
  id: BtnId;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

/** 自动/手动两套布局（画布像素坐标，中心定位） */
const layoutOf = (mode: 'auto' | 'manual'): Btn[] =>
  mode === 'auto'
    ? [
        { id: 'speed0', x: 98, y: 84, w: 172, h: 112, label: '悠闲' },
        { id: 'speed1', x: 280, y: 84, w: 172, h: 112, label: '标准' },
        { id: 'speed2', x: 462, y: 84, w: 172, h: 112, label: '熟练' },
        { id: 'toManual', x: 145, y: 236, w: 252, h: 112, label: '切到手动' },
        { id: 'rescan', x: 416, y: 236, w: 252, h: 112, label: '⟳ 重新扫描' },
      ]
    : [
        { id: 'prev', x: 145, y: 84, w: 252, h: 112, label: '◀ 上一步' },
        { id: 'next', x: 416, y: 84, w: 252, h: 112, label: '下一步 ▶' },
        { id: 'toAuto', x: 145, y: 236, w: 252, h: 112, label: '切到自动' },
        { id: 'rescan', x: 416, y: 236, w: 252, h: 112, label: '⟳ 重新扫描' },
      ];

const FONT = '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif';

export class ControlPanelSystem extends createSystem({}) {
  private group = new Group();
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private texture!: CanvasTexture;
  private material!: MeshBasicMaterial;
  private leftHand: HandSnapshot = makeHandSnapshot();
  private rightHand: HandSnapshot = makeHandSnapshot();
  private expanded = false;
  private handLost = false;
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
  private tmpPos = new Vector3();
  private tmpDir = new Vector3();
  private upDir = new Vector3();
  private dirty = true;
  private visible = false;
  private lastDrawSignature = '';

  init(): void {
    this.canvas = document.createElement('canvas');
    this.canvas.width = CANVAS_W;
    this.canvas.height = CANVAS_H;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.material = new MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const mesh = new Mesh(new PlaneGeometry(PANEL_W_M, PANEL_H_M), this.material);
    mesh.renderOrder = 12;
    this.group.add(mesh);
    this.group.visible = false;
    this.taught = localStorage.getItem('mf.panel.taught') === '1';

    this.world.createTransformEntity(this.group);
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
    panelExpanded.value = v;
    followFlow?.setPanelExpanded(v);
    if (!teaching) {
      this.taught = true;
      localStorage.setItem('mf.panel.taught', '1');
    }
    if (!v) this.teachUntil = -1;
    this.hoverBtn = null;
    this.pressedBtn = null;
    this.longPressProgress = 0;
    this.dirty = true;
  }

  update(delta: number): void {
    const phase = flowPhase.peek();
    const inFollow = phase === 'following' || phase === 'celebrating';
    sampleHand(this.world, 'left', this.leftHand);
    sampleHand(this.world, 'right', this.rightHand);
    const leftTracked = this.leftHand.tracked;
    this.handLost = inFollow && !leftTracked;

    if (!inFollow) {
      this.setVisible(false);
      if (this.expanded) this.setExpanded(false);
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

    this.setVisible(this.expanded && !this.handLost);

    // 外部状态（模式/步号/速度）变化时重绘
    const st = followFlow?.getState();
    const signature = st
      ? `${st.mode}|${st.speed}|${st.stepIndex}|${st.celebrating ? 1 : 0}|${this.hoverBtn ?? ''}`
      : '';
    if (signature !== this.lastDrawSignature) {
      this.lastDrawSignature = signature;
      this.dirty = true;
    }
    if (this.dirty || this.longPressProgress > 0) {
      this.draw();
      this.dirty = false;
    }
  }

  private isHandInputActive(): boolean {
    return this.rightHand.tracked || this.leftHand.tracked;
  }

  private setVisible(v: boolean): void {
    if (this.visible === v) return;
    this.visible = v;
    this.group.visible = v;
  }

  /** 跟手锚定 + 阻尼（λ≈10 指数平滑） */
  private updateAnchoring(dt: number): void {
    const wrist = this.leftHand.wrist;
    // 上偏 15cm：世界向上与朝头显方向的混合，偏视野内侧
    this.tmpDir.subVectors(this.headPos, wrist).normalize();
    this.upDir.set(0, 1, 0).addScaledVector(this.tmpDir, 0.45).normalize();
    this.panelTargetPos.copy(wrist).addScaledVector(this.upDir, 0.15).addScaledVector(this.tmpDir, 0.03);
    // lookAt 头显（面板朝 +Z，yaw = atan2(dx, dz)）
    const dx = this.headPos.x - this.panelTargetPos.x;
    const dz = this.headPos.z - this.panelTargetPos.z;
    const yaw = Math.atan2(dx, dz);
    this.targetQuat.setFromAxisAngle(new Vector3(0, 1, 0), yaw);

    const alpha = 1 - Math.exp(-DAMPING * dt);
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
    const dz = this.headPos.z - this.panelTargetPos.z;
    const yaw = Math.atan2(dx, dz);
    this.targetQuat.setFromAxisAngle(new Vector3(0, 1, 0), yaw);
    this.panelPos.lerp(this.panelTargetPos, 0.12);
    this.panelQuat.slerp(this.targetQuat, 0.12);
    this.group.position.copy(this.panelPos);
    this.group.quaternion.copy(this.panelQuat);
  }

  /** 激活区：左手手背上方 5cm */
  private activationCenter(out: Vector3): Vector3 {
    return out
      .copy(this.leftHand.middleMC)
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
    const dist = this.rightHand.indexTip.distanceTo(this.tmpPos);
    if (!this.expanded && dist < EXPAND_DIST) {
      this.setExpanded(true);
      Sfx.play('pop', 0.5);
    } else if (this.expanded && dist > COLLAPSE_DIST && this.teachUntil < 0) {
      this.setExpanded(false);
    }
  }

  /** 两段式 poke + 长按 */
  private updatePoke(dt: number): void {
    const mode = flowPhase.peek() === 'celebrating' ? 'done' : (followFlow?.getState().mode ?? 'auto');
    const layout = layoutOf(mode === 'done' ? 'auto' : mode);
    if (!this.rightHand.tracked) {
      if (this.pressedBtn) this.pressedBtn = null;
      this.longPressProgress = 0;
      return;
    }
    // 指尖 → 面板局部坐标（面板面朝 +Z）
    this.tmpPos.copy(this.rightHand.indexTip);
    this.group.worldToLocal(this.tmpPos);
    const lx = this.tmpPos.x;
    const ly = this.tmpPos.y;
    const lz = this.tmpPos.z;

    let newHover: BtnId | null = null;
    for (const b of layout) {
      const x0 = (b.x - b.w / 2) / CANVAS_W - 0.5;
      const x1 = (b.x + b.w / 2) / CANVAS_W - 0.5;
      const y1 = 0.5 - (b.y - b.h / 2) / CANVAS_H;
      const y0 = 0.5 - (b.y + b.h / 2) / CANVAS_H;
      const pad = 0.006;
      if (
        lx > x0 * PANEL_W_M - pad &&
        lx < x1 * PANEL_W_M + pad &&
        ly > y0 * PANEL_H_M - pad &&
        ly < y1 * PANEL_H_M + pad &&
        lz > -0.01 &&
        lz < HOVER_DEPTH
      ) {
        newHover = b.id;
        break;
      }
    }
    if (newHover !== this.hoverBtn) {
      this.hoverBtn = newHover;
      this.dirty = true;
    }

    // 触发：进入 press 深度且未闭锁
    if (
      newHover !== null &&
      this.pressedBtn === null &&
      lz <= PRESS_DEPTH &&
      !this.latched.has(newHover)
    ) {
      this.pressedBtn = newHover;
      this.pressStart = 0;
      this.latched.add(newHover);
      this.dirty = true;
      if (newHover !== 'rescan') {
        this.activate(newHover);
      }
    }

    // 长按重扫进度
    if (this.pressedBtn === 'rescan') {
      const holding = newHover === 'rescan' && lz <= RELEASE_DEPTH + 0.004;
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
        this.dirty = true;
      }
    } else {
      this.longPressProgress = 0;
    }

    // 解锁：指尖撤回
    for (const id of [...this.latched]) {
      if (id === 'rescan' && this.pressedBtn === 'rescan') continue;
      if (newHover !== id || lz > RELEASE_DEPTH) {
        this.latched.delete(id);
        if (this.pressedBtn === id) {
          this.pressedBtn = null;
          this.dirty = true;
        }
      }
    }
  }

  private activate(id: BtnId): void {
    const flow = followFlow;
    if (!flow) return;
    const state = flow.getState();
    switch (id) {
      case 'speed0':
      case 'speed1':
      case 'speed2':
        flow.setSpeed(Number(id.slice(-1)));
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
      default:
        break;
    }
    void state;
    this.dirty = true;
  }

  // ------------------------------------------------------------------
  // 绘制
  // ------------------------------------------------------------------

  private draw(): void {
    const { ctx } = this;
    const flowState = followFlow?.getState();
    const mode = flowState?.mode ?? 'auto';
    const celebrating = flowState?.celebrating ?? false;
    const W = CANVAS_W;
    const H = CANVAS_H;
    ctx.clearRect(0, 0, W, H);

    // 面板底
    const r = 30;
    ctx.beginPath();
    ctx.moveTo(r + 6, 4);
    ctx.arcTo(W - 4, 4, W - 4, H - 4, r);
    ctx.arcTo(W - 4, H - 4, 4, H - 4, r);
    ctx.arcTo(4, H - 4, 4, 4, r);
    ctx.arcTo(4, 4, W - 4, 4, r);
    ctx.closePath();
    ctx.fillStyle = 'rgba(15, 18, 25, 0.94)';
    ctx.fill();

    const layout = celebrating
      ? layoutOf('auto').filter((b) => b.id === 'rescan')
      : layoutOf(mode);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const b of layout) {
      const isSpeed = b.id.startsWith('speed');
      const speedOn = isSpeed && flowState?.speed === Number(b.id.slice(-1));
      const hovered = this.hoverBtn === b.id;
      const pressed = this.pressedBtn === b.id;
      const disabled =
        celebrating ||
        (b.id === 'prev' && (flowState?.canPrev === false)) ||
        (isSpeed && mode !== 'auto');
      const x = b.x - b.w / 2;
      const y = b.y - b.h / 2;

      // 底色
      ctx.beginPath();
      const br = 22;
      ctx.moveTo(x + br, y);
      ctx.arcTo(x + b.w, y, x + b.w, y + b.h, br);
      ctx.arcTo(x + b.w, y + b.h, x, y + b.h, br);
      ctx.arcTo(x, y + b.h, x, y, br);
      ctx.arcTo(x, y, x + b.w, y, br);
      ctx.closePath();
      if (speedOn) {
        ctx.fillStyle = 'rgba(64, 148, 106, 0.95)';
      } else if (pressed) {
        ctx.fillStyle = 'rgba(90, 130, 200, 0.9)';
      } else if (hovered) {
        ctx.fillStyle = 'rgba(66, 76, 96, 0.95)';
      } else {
        ctx.fillStyle = 'rgba(40, 46, 60, 0.95)';
      }
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = hovered || speedOn ? 'rgba(140, 200, 255, 0.9)' : 'rgba(255,255,255,0.18)';
      ctx.stroke();

      // 文字
      ctx.font = `600 ${b.label.length > 4 ? 40 : 44}px ${FONT}`;
      ctx.fillStyle = disabled ? 'rgba(200,205,215,0.4)' : '#f0f4fa';
      ctx.fillText(b.label, b.x, b.y + 2);

      // hover 放大框
      if (hovered && !speedOn) {
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(140, 200, 255, 0.55)';
        ctx.strokeRect(x - 8, y - 8, b.w + 16, b.h + 16);
      }

      // 长按环形进度
      if (b.id === 'rescan' && this.longPressProgress > 0) {
        ctx.beginPath();
        ctx.arc(
          b.x,
          b.y,
          Math.max(b.w, b.h) / 2 + 10,
          -Math.PI / 2,
          -Math.PI / 2 + this.longPressProgress * Math.PI * 2,
        );
        ctx.lineWidth = 8;
        ctx.strokeStyle = 'rgba(120, 235, 165, 0.95)';
        ctx.stroke();
      }
    }

    // 顶部模式指示
    ctx.font = `500 30px ${FONT}`;
    ctx.fillStyle = 'rgba(220, 228, 240, 0.55)';
    ctx.fillText(
      celebrating ? '长按 ⟳ 重新扫描' : mode === 'auto' ? '自动播放' : '手动模式',
      W / 2,
      36,
    );

    this.texture.needsUpdate = true;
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
