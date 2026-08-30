/**
 * 录制式 2D canvas 桩：记录真实绘制代码的调用并转为 SVG。
 * 仅覆盖 control-panel-system.drawBase/PanelButton.draw 用到的子集；
 * arcTo 圆角用二次曲线近似（视觉预览用，断言用结构化记录）。
 */

const f = (v: number): string => v.toFixed(2);

interface ArcRec {
  kind: 'arc';
  cx: number;
  cy: number;
  r: number;
  lineWidth: number;
}

export class RecordingCtx {
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 1;
  font = '';
  textAlign = '';
  textBaseline = '';
  lineCap = '';

  /** 结构化记录（断言用） */
  readonly arcs: ArcRec[] = [];
  readonly texts: { t: string; x: number; y: number }[] = [];

  private ops: string[] = [];
  private path = '';
  private curX = 0;
  private curY = 0;

  svgBody(): string {
    return this.ops.join('\n');
  }

  clearRect(): void {
    this.ops.length = 0;
    this.path = '';
  }

  beginPath(): void {
    this.path = '';
  }

  moveTo(x: number, y: number): void {
    this.curX = x;
    this.curY = y;
    this.path += `M${x.toFixed(2)},${y.toFixed(2)}`;
  }

  lineTo(x: number, y: number): void {
    this.curX = x;
    this.curY = y;
    this.path += `L${x.toFixed(2)},${y.toFixed(2)}`;
  }

  /** 圆角近似：切入切点 + 二次曲线过角点 */
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void {
    const dx1 = x1 - this.curX;
    const dy1 = y1 - this.curY;
    const len1 = Math.hypot(dx1, dy1) || 1;
    const dx2 = x2 - x1;
    const dy2 = y2 - y1;
    const len2 = Math.hypot(dx2, dy2) || 1;
    const t = Math.min(r, len1 / 2, len2 / 2);
    const t1x = x1 - (dx1 / len1) * t;
    const t1y = y1 - (dy1 / len1) * t;
    const t2x = x1 + (dx2 / len2) * t;
    const t2y = y1 + (dy2 / len2) * t;
    this.path += `L${t1x.toFixed(2)},${t1y.toFixed(2)}Q${x1.toFixed(2)},${y1.toFixed(2)},${t2x.toFixed(2)},${t2y.toFixed(2)}`;
    this.curX = t2x;
    this.curY = t2y;
  }

  arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw = false): void {
    let delta = a1 - a0;
    if (ccw) {
      while (delta > 0) delta -= Math.PI * 2;
    } else {
      while (delta < 0) delta += Math.PI * 2;
    }
    const twoPi = Math.PI * 2;
    const full = Math.abs(delta) >= twoPi - 1e-6;
    const sweep = ccw ? 0 : 1;
    const pt = (a: number): [number, number] => [
      cx + r * Math.cos(a),
      cy + r * Math.sin(a),
    ];
    const seg = (fromA: number, toA: number): void => {
      const [ex, ey] = pt(toA);
      const large = Math.abs(toA - fromA) > Math.PI ? 1 : 0;
      this.path += `A${r.toFixed(2)},${r.toFixed(2)},0,${large},${sweep},${ex.toFixed(2)},${ey.toFixed(2)}`;
      this.curX = ex;
      this.curY = ey;
    };
    const [sx, sy] = pt(a0);
    this.path += this.path === '' ? `M${sx.toFixed(2)},${sy.toFixed(2)}` : `L${sx.toFixed(2)},${sy.toFixed(2)}`;
    if (full) {
      seg(a0, a0 + Math.PI);
      seg(a0 + Math.PI, a0 + twoPi);
    } else if (Math.abs(delta) > 1e-6) {
      seg(a0, a1);
    }
    this.arcs.push({ kind: 'arc', cx, cy, r, lineWidth: this.lineWidth });
  }

  closePath(): void {
    this.path += 'Z';
  }

  fill(): void {
    this.ops.push(`<path d="${this.path}" fill="${this.fillStyle}" stroke="none"/>`);
  }

  stroke(): void {
    this.ops.push(
      `<path d="${this.path}" fill="none" stroke="${this.strokeStyle}" stroke-width="${this.lineWidth}"${this.lineCap ? ` stroke-linecap="${this.lineCap}"` : ''}/>`,
    );
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    this.ops.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${this.fillStyle}"/>`);
  }

  fillText(t: string, x: number, y: number): void {
    const size = /([\d.]+)px/.exec(this.font)?.[1] ?? '16';
    const family = /px\s+(.+)$/.exec(this.font)?.[1] ?? 'sans-serif';
    const anchor =
      this.textAlign === 'center' ? 'middle' : this.textAlign === 'right' ? 'end' : 'start';
    const baseline =
      this.textBaseline === 'middle' ? 'central' : this.textBaseline === 'top' ? 'hanging' : 'auto';
    this.ops.push(
      `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="${family.replace(/"/g, "'")}" font-size="${size}" font-weight="600" fill="${this.fillStyle}" text-anchor="${anchor}" dominant-baseline="${baseline}">${t.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`,
    );
    this.texts.push({ t, x, y });
  }
}

export interface RecordingCanvas {
  width: number;
  height: number;
  ctx: RecordingCtx;
  getContext(): RecordingCtx;
}

export const makeRecordingCanvas = (): RecordingCanvas => {
  const ctx = new RecordingCtx();
  const canvas: RecordingCanvas = {
    width: 0,
    height: 0,
    ctx,
    getContext: (): RecordingCtx => ctx,
  };
  return canvas;
};

void f;
