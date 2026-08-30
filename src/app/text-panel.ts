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

/** 多行面板的一行（调试 HUD 用） */
export interface PanelLine {
  text: string;
  /** 文本色，默认主文案色 */
  color?: string;
  /** 重要行：超宽时折行显示（最多 3 行）而不是截断 */
  wrap?: boolean;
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
    /** 超宽时逐步缩字号，避免文案被裁切 */
    const fitFont = (text: string, basePx: number, minPx: number, weight: string): void => {
      let size = basePx;
      ctx.font = `${weight} ${size}px ${FONT_STACK}`;
      while (ctx.measureText(text).width > W - 60 && size > minPx) {
        size -= 4;
        ctx.font = `${weight} ${size}px ${FONT_STACK}`;
      }
    };
    if (sub && subFontPx) {
      fitFont(main, mainFontPx, mainFontPx * 0.45, '600');
      ctx.fillStyle = accent ? '#d6ffe6' : '#f2f5fa';
      ctx.fillText(main, W / 2, H * 0.38);
      fitFont(sub, subFontPx, subFontPx * 0.6, '500');
      ctx.fillStyle = 'rgba(235, 240, 248, 0.75)';
      ctx.fillText(sub, W / 2, H * 0.76);
    } else {
      fitFont(main, mainFontPx, mainFontPx * 0.45, '600');
      ctx.fillStyle = accent ? '#d6ffe6' : '#f2f5fa';
      ctx.fillText(main, W / 2, H / 2);
    }
    this.texture.needsUpdate = true;
  }

  /**
   * 多行左对齐文本（调试 HUD 用）：行高按实际行数自适应；普通行超宽按像素
   * 截断加省略号，wrap 行折行（最多 3 行）。内容不变则跳过重绘，
   * 与 setText 共用 lastKey 去重。
   */
  setLines(lines: readonly PanelLine[]): void {
    const key = `L:${lines.map((l) => `${l.color ?? ''}\u0001${l.wrap ? 'w' : ''}\u0001${l.text}`).join('\n')}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    const { ctx, canvas } = this;
    const { widthPx: W, heightPx: H, mainFontPx, radius } = this.style;
    ctx.clearRect(0, 0, W, H);

    const r = radius;
    ctx.beginPath();
    ctx.moveTo(r + 8, 4);
    ctx.arcTo(W - 4, 4, W - 4, H - 4, r);
    ctx.arcTo(W - 4, H - 4, 4, H - 4, r);
    ctx.arcTo(4, H - 4, 4, 4, r);
    ctx.arcTo(4, 4, W - 4, 4, r);
    ctx.closePath();
    ctx.fillStyle = 'rgba(13, 16, 23, 0.88)';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.stroke();

    if (lines.length === 0) {
      this.texture.needsUpdate = true;
      return;
    }
    const padX = 30;
    const padY = 22;
    const maxW = W - padX * 2;
    const minSize = 30;
    const fontOf = (s: number): string => `500 ${s}px ${FONT_STACK}`;

    /** 按当前字号把逻辑行展开为渲染行（截断或折行） */
    const buildRows = (size: number): { text: string; color: string }[] => {
      ctx.font = fontOf(size);
      const rows: { text: string; color: string }[] = [];
      for (const l of lines) {
        const color = l.color ?? '#eef2f9';
        if (ctx.measureText(l.text).width <= maxW) {
          rows.push({ text: l.text, color });
          continue;
        }
        if (!l.wrap) {
          let hi = l.text.length;
          while (hi > 1 && ctx.measureText(`${l.text.slice(0, hi)}…`).width > maxW) hi--;
          rows.push({ text: `${l.text.slice(0, hi)}…`, color });
          continue;
        }
        let rest = l.text;
        for (let row = 0; row < 3 && rest.length > 0; row++) {
          if (row < 2 && ctx.measureText(rest).width <= maxW) {
            rows.push({ text: rest, color });
            rest = '';
            break;
          }
          let hi = rest.length;
          const suffix = row === 2 ? '…' : '';
          while (hi > 1 && ctx.measureText(`${rest.slice(0, hi)}${suffix}`).width > maxW) hi--;
          rows.push({ text: `${rest.slice(0, hi)}${suffix}`, color });
          rest = rest.slice(hi);
        }
      }
      return rows;
    };

    let size = Math.max(
      Math.min(mainFontPx, ((H - padY * 2) / lines.length) * 0.78),
      minSize,
    );
    let rows = buildRows(size);
    // 折行后行数增多 → 按实际行数收缩字号并重排一次
    const sizeAfterWrap = Math.max(
      Math.min(size, ((H - padY * 2) / rows.length) * 0.78),
      minSize,
    );
    if (sizeAfterWrap < size) {
      size = sizeAfterWrap;
      rows = buildRows(size);
    }

    ctx.font = fontOf(size);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const lineH = Math.min((H - padY * 2) / rows.length, mainFontPx * 1.5);
    const y0 = (H - lineH * rows.length) / 2;
    for (let i = 0; i < rows.length; i++) {
      ctx.fillStyle = rows[i].color;
      ctx.fillText(rows[i].text, padX, y0 + lineH * (i + 0.5));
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
