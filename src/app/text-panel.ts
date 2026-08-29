/**
 * 系统贴图公共设施 — CJK 文本用 Canvas 渲染（浏览器字体栈原生支持中文，
 * 规避 UIKitML 远程字体加载风险），仅在内容变化时重绘。
 */

import {
  CanvasTexture,
  Color,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SRGBColorSpace,
} from '@iwsdk/core';

export interface PanelStyle {
  widthPx: number;
  heightPx: number;
  /** 世界尺寸（米） */
  worldW: number;
  worldH: number;
  mainFontPx: number;
  subFontPx?: number;
  radius: number;
}

const FONT_STACK =
  '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", "HarmonyOS Sans SC", system-ui, sans-serif';

export class TextPanel {
  readonly group = new Group();
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private texture: CanvasTexture;
  private mesh: Mesh;
  private material: MeshBasicMaterial;
  private lastKey = '';
  private lastOpacity = 1;
  readonly style: PanelStyle;

  constructor(style: PanelStyle) {
    this.style = style;
    this.canvas = document.createElement('canvas');
    this.canvas.width = style.widthPx;
    this.canvas.height = style.heightPx;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.minFilter = LinearFilter;
    this.texture.magFilter = LinearFilter;
    this.material = new MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new Mesh(
      new PlaneGeometry(style.worldW, style.worldH),
      this.material,
    );
    this.mesh.renderOrder = 10;
    this.group.add(this.mesh);
  }

  /** 主文案 + 可选小字副文案；key 相同则跳过重绘 */
  setText(main: string, sub?: string, accent = false): void {
    const key = `${main}|${sub ?? ''}|${accent}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    const { ctx, canvas } = this;
    const { widthPx: W, heightPx: H, mainFontPx, subFontPx, radius } = this.style;
    ctx.clearRect(0, 0, W, H);

    // 圆角深色底
    const r = radius;
    ctx.beginPath();
    ctx.moveTo(r + 8, 4);
    ctx.arcTo(W - 4, 4, W - 4, H - 4, r);
    ctx.arcTo(W - 4, H - 4, 4, H - 4, r);
    ctx.arcTo(4, H - 4, 4, 4, r);
    ctx.arcTo(4, 4, W - 4, 4, r);
    ctx.closePath();
    ctx.fillStyle = accent ? 'rgba(24, 40, 30, 0.88)' : 'rgba(16, 19, 26, 0.85)';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = accent ? 'rgba(120, 230, 160, 0.9)' : 'rgba(255,255,255,0.22)';
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (sub && subFontPx) {
      ctx.font = `600 ${mainFontPx}px ${FONT_STACK}`;
      ctx.fillStyle = accent ? '#d6ffe6' : '#f2f5fa';
      ctx.fillText(main, W / 2, H * 0.38);
      ctx.font = `500 ${subFontPx}px ${FONT_STACK}`;
      ctx.fillStyle = 'rgba(235, 240, 248, 0.75)';
      ctx.fillText(sub, W / 2, H * 0.76);
    } else {
      ctx.font = `600 ${mainFontPx}px ${FONT_STACK}`;
      ctx.fillStyle = accent ? '#d6ffe6' : '#f2f5fa';
      // 长文案缩字号
      let size = mainFontPx;
      while (ctx.measureText(main).width > W - 60 && size > mainFontPx * 0.55) {
        size -= 4;
        ctx.font = `600 ${size}px ${FONT_STACK}`;
      }
      ctx.fillText(main, W / 2, H / 2);
    }
    this.texture.needsUpdate = true;
  }

  setOpacity(v: number): void {
    if (Math.abs(v - this.lastOpacity) < 0.005) return;
    this.lastOpacity = v;
    this.material.opacity = v;
    this.group.visible = v > 0.01;
  }

  set visible(v: boolean) {
    this.group.visible = v && this.lastOpacity > 0.01;
  }

  get visible(): boolean {
    return this.group.visible;
  }

  dispose(): void {
    this.texture.dispose();
    this.material.dispose();
    (this.mesh.geometry as PlaneGeometry).dispose();
  }
}

/** 颜色十六进制（与 lib Color 对应） */
export const COLOR_HEX: Record<string, string> = {
  white: '#f2f4f8',
  red: '#e0342c',
  green: '#27b34f',
  yellow: '#f0d023',
  orange: '#f07f1e',
  blue: '#2a6df0',
};

export const colorOf = (c: string): Color => new Color(COLOR_HEX[c] ?? '#888888');
