/**
 * ViewfinderSystem — 外侧相机生命周期 + 取景器面板 + 降采样检测。
 *
 * 真机性能要点（Quest）：
 *   - 视频帧 → 2D canvas 的 drawImage 与 getImageData 都在主线程且不便宜，
 *     因此画布与检测各自限频、限分辨率，且用 video.currentTime 去重，
 *     没有新视频帧时完全不做工作。
 *   - 检测 5Hz / 192×144；取景器重绘 8Hz / 384×288。
 *   - 稳定判定：连续 3 次同序列 + 持续 ≥0.5s（低帧率下依然可靠）。
 *
 * 模块级控制函数（pause/resume/setOpacity/setDevice）供扫描流调用。
 */

import {
  CameraSource,
  CameraState,
  CanvasTexture,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  VideoTexture,
  createSystem,
  type Entity,
} from '@iwsdk/core';
import { ViewfinderTag } from '../app/tags';
import { detection, type DetectionState, flowPhase, viewfinderVisible } from '../app/state';
import { layoutRoot } from '../app/layout';
import { detectFace, type DetectPrior } from '../lib/vision/lattice-detector';
import { COLOR_HEX } from '../app/text-panel';
import { debugLog, debugStats } from '../app/debug';

const PANEL_W = 0.34;
const PANEL_H = 0.255;
const CANVAS_W = 384;
const CANVAS_H = 288;
const DETECT_W = 320;
const DETECT_H = 240;
const STABLE_SEC = 0.5;
const DRAW_INTERVAL = 0.125; // 8Hz
const DETECT_INTERVAL = 0.2; // 5Hz
const STABLE_SAMPLES = 3;

export class ViewfinderService {
  entity: Entity | null = null;
  /** 底层：空闲提示画布（无视频时显示） */
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: CanvasTexture;
  mesh: Mesh;
  material: MeshBasicMaterial;
  /** GPU 视频面：直接用 CameraSource 的 VideoTexture，主线程零拷贝 */
  videoMesh: Mesh;
  videoMaterial: MeshBasicMaterial;
  /** 叠加层：仅检测框/九宫格，内容变化时才重绘 */
  overlayCanvas: HTMLCanvasElement;
  overlayCtx: CanvasRenderingContext2D;
  overlayTexture: CanvasTexture;
  overlayMesh: Mesh;
  group = new Group();
  deviceId = '';
  /** 流程期望透明度（扫描进入/转场淡出）与用户显示开关分离，乘算生效 */
  private flowOpacity = 1;
  private userVisible = true;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = CANVAS_W;
    this.canvas.height = CANVAS_H;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.material = new MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new Mesh(new PlaneGeometry(PANEL_W, PANEL_H), this.material);
    this.mesh.renderOrder = 8;
    this.group.add(this.mesh);

    const plane = new PlaneGeometry(PANEL_W, PANEL_H);
    this.videoMaterial = new MeshBasicMaterial({
      transparent: true,
      depthWrite: false,
    });
    this.videoMesh = new Mesh(plane, this.videoMaterial);
    this.videoMesh.renderOrder = 7;
    this.videoMesh.visible = false;
    this.group.add(this.videoMesh);

    this.overlayCanvas = document.createElement('canvas');
    this.overlayCanvas.width = CANVAS_W;
    this.overlayCanvas.height = CANVAS_H;
    this.overlayCtx = this.overlayCanvas.getContext('2d')!;
    this.overlayTexture = new CanvasTexture(this.overlayCanvas);
    this.overlayTexture.colorSpace = SRGBColorSpace;
    const overlayMat = new MeshBasicMaterial({
      map: this.overlayTexture,
      transparent: true,
      depthWrite: false,
    });
    this.overlayMesh = new Mesh(plane, overlayMat);
    this.overlayMesh.renderOrder = 9;
    this.overlayMesh.position.z = 0.0012;
    this.group.add(this.overlayMesh);
  }

  get video(): HTMLVideoElement | null {
    if (!this.entity) return null;
    return (this.entity.getValue(CameraSource, 'videoElement') as HTMLVideoElement | null) ?? null;
  }

  cameraState(): string {
    if (!this.entity) return CameraState.Inactive;
    return this.entity.getValue(CameraSource, 'state') as string;
  }

  /** 流程透明度（begin 置 1 / 转场淡出）；用户关闭显示时隐藏持续生效 */
  setOpacity(v: number): void {
    this.flowOpacity = v;
    this.applyVisibility();
  }

  /** 用户显示开关：只退出渲染，采集与检测照常 */
  setUserVisible(v: boolean): void {
    this.userVisible = v;
    this.applyVisibility();
  }

  private applyVisibility(): void {
    this.material.opacity = this.flowOpacity;
    this.group.visible = this.userVisible && this.flowOpacity > 0.01;
  }
}

export let viewfinder: ViewfinderService;

// ---- 模块级状态与控制 --------------------------------------------------

let sys: ViewfinderFlowSystem | null = null;
let paused = false;
let everStarted = false;
let pendingDeviceId = '';

const addCameraComponent = (deviceId: string): void => {
  viewfinder.entity?.addComponent(CameraSource, {
    deviceId,
    facing: deviceId ? 'unknown' : 'back',
    width: 1280,
    height: 960,
    frameRate: 30,
  });
};

const stopStream = (): void => {
  const e = viewfinder.entity;
  if (!e || !e.hasComponent(CameraSource)) return;
  const stream = e.getValue(CameraSource, 'stream') as MediaStream | null;
  stream?.getTracks().forEach((t) => t.stop());
  e.setValue(CameraSource, 'stream', null);
};

/**
 * 平面页授权成功后启动相机（唯一启动入口 — 避免权限未授予时的重试风暴）。
 */
export const startViewfinderCamera = (deviceId: string): void => {
  if (!viewfinder) {
    pendingDeviceId = deviceId;
    return;
  }
  everStarted = true;
  paused = false;
  viewfinder.deviceId = deviceId;
  if (viewfinder.entity?.hasComponent(CameraSource)) {
    stopStream();
    viewfinder.entity.removeComponent(CameraSource);
  }
  addCameraComponent(deviceId);
  debugLog('cam', `启动 deviceId=${deviceId.slice(0, 8)}…`);
};

/** 停止采集与检测（进入跟随阶段） */
export const pauseViewfinder = (): void => {
  if (paused) return;
  paused = true;
  // CameraSystem 清理会 dispose VideoTexture：先摘引用避免悬空
  viewfinder.videoMaterial.map = null;
  viewfinder.videoMaterial.needsUpdate = true;
  viewfinder.videoMesh.visible = false;
  viewfinder.mesh.visible = true;
  if (!everStarted) return;
  stopStream();
  viewfinder.entity?.removeComponent(CameraSource);
  sys?.resetStability();
  sys?.clearOverlay();
};

/** 恢复采集（重新扫描）；从未启动过则忽略 */
export const resumeViewfinder = (): void => {
  if (!paused || !everStarted) return;
  paused = false;
  addCameraComponent(viewfinder.deviceId);
};

/** 切换相机设备（平面页手动兜底）；未授权/未启动时暂存 */
export const setViewfinderDevice = (deviceId: string): void => {
  if (!viewfinder || !everStarted) {
    pendingDeviceId = deviceId;
    return;
  }
  viewfinder.deviceId = deviceId;
  const e = viewfinder.entity;
  if (!e) return;
  if (e.hasComponent(CameraSource)) {
    stopStream();
    e.removeComponent(CameraSource);
  }
  addCameraComponent(deviceId);
  debugLog('cam', `切换 deviceId=${deviceId.slice(0, 8)}…`);
};

// ------------------------------------------------------------------------

export class ViewfinderFlowSystem extends createSystem({
  panels: { required: [ViewfinderTag] },
}) {
  private detectCanvas!: HTMLCanvasElement;
  private detectCtx!: CanvasRenderingContext2D;
  private lastDraw = -1;
  private lastDetect = -1;
  private lastVideoTime = -1;
  private signatures: { sig: string; ok: boolean }[] = [];
  private stableSig: string | null = null;
  private stableSince = 0;
  private errorSince = -1;
  private lastResult: ReturnType<typeof detectFace> | null = null;
  private detectCount = 0;
  private detectMsEMA = 0;
  private detLogTimer = 0;

  init(): void {
    this.detectCanvas = document.createElement('canvas');
    this.detectCanvas.width = DETECT_W;
    this.detectCanvas.height = DETECT_H;
    this.detectCtx = this.detectCanvas.getContext('2d', { willReadFrequently: true })!;

    viewfinder = new ViewfinderService();
    const entity = this.world.createTransformEntity(viewfinder.group);
    entity.addComponent(ViewfinderTag);
    // 取景器随布局整体锚定（坐标为布局局部）
    layoutRoot.add(viewfinder.group);
    viewfinder.group.position.set(0.3, 1.47, -0.56);
    viewfinder.entity = entity;
    // 相机不在此启动：等平面页授权后 startViewfinderCamera() 再挂 CameraSource
    if (pendingDeviceId) startViewfinderCamera(pendingDeviceId);
    sys = this;
    this.drawIdleFrame('正在启动相机…');
    this.cleanupFuncs.push(
      viewfinderVisible.subscribe((v) => viewfinder.setUserVisible(v)),
    );
  }

  private videoTextureOf(): VideoTexture | null {
    const e = viewfinder.entity;
    if (!e) return null;
    return (e.getValue(CameraSource, 'texture') as VideoTexture | null) ?? null;
  }

  private currentVideoTexture: VideoTexture | null = null;

  private setVideoTexture(tex: VideoTexture | null): void {
    if (tex === this.currentVideoTexture) return;
    this.currentVideoTexture = tex;
    if (tex) {
      viewfinder.videoMaterial.map = tex;
      viewfinder.videoMaterial.needsUpdate = true;
      viewfinder.videoMesh.visible = true;
      viewfinder.mesh.visible = false; // 空闲画布退场
    } else {
      viewfinder.videoMaterial.map = null;
      viewfinder.videoMaterial.needsUpdate = true;
      viewfinder.videoMesh.visible = false;
      viewfinder.mesh.visible = true;
    }
  }

  resetStability(): void {
    this.signatures = [];
    this.stableSig = null;
    this.lastResult = null;
    detection.value = {
      ok: false,
      colors: Array(9).fill(null),
      stable: false,
      stableColors: null,
      seen: false,
      tooDark: false,
      tooSmall: false,
      gridBox: null,
    };
  }

  clearOverlay(): void {
    const { overlayCtx: ctx } = viewfinder;
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    viewfinder.overlayTexture.needsUpdate = true;
  }

  update(_delta: number, time: number): void {
    if (paused) return;
    const now = time;
    const state = viewfinder.cameraState();
    const video = viewfinder.video;
    debugStats.cam =
      state === CameraState.Active && video
        ? `${video.videoWidth}×${video.videoHeight}`
        : state;

    if (state === CameraState.Error) {
      if (this.errorSince < 0) {
        this.errorSince = now;
        debugLog('cam', '相机进入错误状态');
      }
      if (now - this.errorSince > 2.5) {
        this.drawIdleFrame('相机不可用：请检查权限后重进');
        // 熔断：停止 CameraSystem 的自动重试，避免权限拒绝时的循环风暴
        stopStream();
        viewfinder.entity?.removeComponent(CameraSource);
        this.errorSince = -1;
        return;
      }
    } else {
      this.errorSince = -1;
    }
    if (!video || video.videoWidth === 0 || state !== CameraState.Active) {
      this.setVideoTexture(null);
      return;
    }
    // GPU 视频纹理：只在纹理对象变化时挂一次
    const videoTexture = this.videoTextureOf();
    this.setVideoTexture(videoTexture);

    if (now - this.lastDetect >= DETECT_INTERVAL && video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = video.currentTime;
      this.lastDetect = now;
      const t0 = performance.now();
      this.runDetection(video);
      const cost = performance.now() - t0;
      this.detectMsEMA = this.detectMsEMA === 0 ? cost : this.detectMsEMA * 0.8 + cost * 0.2;
      // 检测结果有变化才重绘叠加层（画布无视频像素，开销极小）
      if (now - this.lastDraw >= DRAW_INTERVAL) {
        this.lastDraw = now;
        this.drawOverlay();
      }
    }

    // 周期性检测摘要（每 2s 一次，供 HUD/console）
    this.detLogTimer += _delta;
    if (this.detLogTimer > 2) {
      this.detLogTimer = 0;
      const det = detection.peek();
      const r = this.lastResult;
      debugStats.det = r
        ? `${det.stable ? '稳定' : det.ok ? '有效' : r.gridBox ? '有框' : '无'} c=${
            (det.colors[4] ?? '?')[0]
          } 块${r.components} 格${(r.fillRatio * 9).toFixed(0)}/9 ${this.detectMsEMA.toFixed(0)}ms`
        : '-';
      if (flowPhase.peek() === 'scanning') {
        debugLog(
          'det',
          `${det.stable ? 'STABLE' : det.ok ? 'ok' : r?.gridBox ? 'box' : 'none'} ` +
            `colors=${det.colors.map((c) => (c ? c[0] : '?')).join('')} ` +
            `块=${r?.componentsRaw ?? 0}→${r?.components ?? 0} 命中=${((r?.fillRatio ?? 0) * 9).toFixed(0)}/9 ` +
            `luma=${(r?.meanLuma ?? 0).toFixed(2)} cost=${this.detectMsEMA.toFixed(0)}ms`,
        );
      }
    }
  }

  private prior: DetectPrior | null = null;
  private priorTime = -1e9;

  private runDetection(video: HTMLVideoElement): void {
    this.detectCount++;
    this.detectCtx.drawImage(video, 0, 0, DETECT_W, DETECT_H);
    const img = this.detectCtx.getImageData(0, 0, DETECT_W, DETECT_H);
    const nowS = performance.now() / 1000;
    // 先验只在 1.5s 内有效：翻面等大动作后过期，避免误导选种
    const prior = this.prior && nowS - this.priorTime < 1.5 ? this.prior : null;
    const result = detectFace(
      {
        width: DETECT_W,
        height: DETECT_H,
        data: img.data,
      },
      prior,
    );
    if (result.gridBox) {
      this.prior = {
        cx: result.gridBox.cx,
        cy: result.gridBox.cy,
        pitch: result.gridBox.pitch,
        angle: result.gridBox.angle,
      };
      this.priorTime = nowS;
    }
    this.lastResult = result;

    const sig = result.colors.map((c) => c ?? '?').join('');
    this.signatures.push({ sig, ok: result.ok });
    if (this.signatures.length > STABLE_SAMPLES + 3) this.signatures.shift();

    const now = performance.now() / 1000;
    const n = this.signatures.length;
    const k = Math.min(n, STABLE_SAMPLES + 1);
    // 容忍单帧闪烁：最近 k 帧中与本帧一致且 ok 的 ≥ STABLE_SAMPLES
    let agree = 0;
    for (let i = n - k; i < n; i++) {
      if (this.signatures[i].sig === sig && this.signatures[i].ok) agree++;
    }
    const uniform = agree >= STABLE_SAMPLES;
    if (uniform) {
      if (this.stableSig !== sig) {
        this.stableSig = sig;
        this.stableSince = now;
      }
    } else {
      this.stableSig = null;
    }

    const stable = this.stableSig === sig && uniform && now - this.stableSince >= STABLE_SEC;
    const payload: DetectionState = {
      ok: result.ok,
      colors: result.colors,
      stable,
      stableColors: stable ? result.colors : null,
      seen: result.gridBox != null,
      tooDark: result.tooDark,
      tooSmall: result.tooSmall,
      gridBox: result.gridBox,
    };
    detection.value = payload;
  }

  private drawOverlay(): void {
    const { overlayCtx: ctx } = viewfinder;
    const W = CANVAS_W;
    const H = CANVAS_H;
    ctx.clearRect(0, 0, W, H);
    // 视频面保持原比例填满面板宽（PlaneGeometry 已按 4:3）；
    // 叠加层用与检测画布相同的 4:3 比例直接映射
    const dw = W;
    const dh = H;

    const det = this.lastResult;
    const box = det?.gridBox;
    if (box) {
      const kx = dw / DETECT_W;
      const ky = dh / DETECT_H;
      const stable = detection.peek().stable;
      ctx.save();
      ctx.translate(box.cx * kx, box.cy * ky);
      ctx.rotate(box.angle);
      const w = box.w * kx;
      const h = box.h * ky;
      ctx.strokeStyle = stable ? 'rgba(90, 240, 140, 0.95)' : 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = stable ? 6 : 4;
      ctx.setLineDash(stable ? [] : [12, 8]);
      ctx.strokeRect(-w / 2, -h / 2, w, h);
      ctx.lineWidth = 2.5;
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          const color = det?.colors[r * 3 + c];
          ctx.strokeStyle = color ? COLOR_HEX[color] : 'rgba(255,255,255,0.35)';
          ctx.strokeRect(-w / 2 + (c * w) / 3 + 3, -h / 2 + (r * h) / 3 + 3, w / 3 - 6, h / 3 - 6);
        }
      }
      ctx.restore();
    }

    // 取景框四角
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 5;
    const m = 14;
    const L = 42;
    const corners: [number, number, number, number][] = [
      [m, m, 1, 1],
      [W - m, m, -1, 1],
      [m, H - m, 1, -1],
      [W - m, H - m, -1, -1],
    ];
    for (const [x, y, dx, dy] of corners) {
      ctx.beginPath();
      ctx.moveTo(x + dx * L, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y + dy * L);
      ctx.stroke();
    }
    ctx.restore();

    viewfinder.overlayTexture.needsUpdate = true;
  }

  private drawIdleFrame(message: string): void {
    const { ctx } = viewfinder;
    ctx.fillStyle = '#0b0d12';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    ctx.fillStyle = 'rgba(230, 236, 246, 0.85)';
    ctx.font = '600 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(message, CANVAS_W / 2, CANVAS_H / 2);
    viewfinder.texture.needsUpdate = true;
  }
}
