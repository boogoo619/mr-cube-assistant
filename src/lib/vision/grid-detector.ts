/**
 * 单面九宫格颜色检测 — 纯 JS，无 OpenCV。
 *
 * 流程（DESIGN §3）：降采样输入 → HSV 颜色分割 → 主轴角度估计（协方差）
 * → 最小包围盒（百分位截尾抗噪）→ 九宫格采样（多数表决）。
 * 输出带质量位（太暗/太远/不稳），供扫描流程给环境提示。
 */

import type { Color } from '../cube/model';

export interface PixelData {
  width: number;
  height: number;
  /** RGBA，行主序 */
  data: Uint8ClampedArray | Uint8Array;
}

export interface GridBox {
  cx: number;
  cy: number;
  w: number;
  h: number;
  /** 主轴角度（弧度） */
  angle: number;
}

export interface FaceDetection {
  /** 九宫格全部有效分类 */
  ok: boolean;
  /** 行优先 9 色（含 null=未定） */
  colors: (Color | null)[];
  /** 每格主色占比 0..1 */
  cellConfidence: number[];
  gridBox: GridBox | null;
  /** 包围盒内魔方色像素填充率 */
  fillRatio: number;
  /** 包围盒平均亮度 0..1 */
  meanLuma: number;
  /** 帧内魔方色像素占比 */
  coloredRatio: number;
  tooDark: boolean;
  tooSmall: boolean;
}

const RED_HUE_LOW = 335;
const ORANGE_HIGH = 42;
const YELLOW_HIGH = 78;
const GREEN_HIGH = 172;
const BLUE_HIGH = 270;

/** RGB [0..255] → 分类；null = 未知 */
export function classifyPixel(
  r: number,
  g: number,
  b: number,
): Color | null {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const v = max / 255;
  if (v < 0.14) return null; // 阴影/黑
  const d = (max - min) / 255;
  const s = max === 0 ? 0 : d / v;
  if (s < 0.2) {
    return v > 0.32 ? 'white' : null;
  }
  let h: number;
  if (max === r) {
    h = 60 * (((g - b) / (max - min)) % 6);
  } else if (max === g) {
    h = 60 * ((b - r) / (max - min) + 2);
  } else {
    h = 60 * ((r - g) / (max - min) + 4);
  }
  if (h < 0) h += 360;
  if (h >= RED_HUE_LOW || h < 12) return 'red';
  if (h < ORANGE_HIGH) return 'orange';
  if (h < YELLOW_HIGH) return 'yellow';
  if (h < GREEN_HIGH) return 'green';
  if (h < BLUE_HIGH) return 'blue';
  return null; // 紫/粉红等环境色不认
}

const COLOR_IDS: (Color | null)[] = [
  'white',
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
];

export function detectFace(pd: PixelData): FaceDetection {
  const { width, height, data } = pd;
  const n = width * height;
  const cls = new Int8Array(n).fill(-1);
  let colored = 0;
  let lumaSum = 0;

  for (let i = 0; i < n; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const c = classifyPixel(r, g, b);
    if (c) {
      const id = COLOR_IDS.indexOf(c);
      cls[i] = id;
      colored++;
    }
  }
  const coloredRatio = colored / n;

  const empty: FaceDetection = {
    ok: false,
    colors: Array(9).fill(null),
    cellConfidence: Array(9).fill(0),
    gridBox: null,
    fillRatio: 0,
    meanLuma: 0,
    coloredRatio,
    tooDark: false,
    tooSmall: false,
  };
  if (coloredRatio < 0.015 || colored < 900) return empty;

  // 采样彩色像素坐标（步进 2 降噪提速）
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (cls[y * width + x] >= 0) {
        sx += x;
        sy += y;
        count++;
      }
    }
  }
  const mx = sx / count;
  const my = sy / count;

  // 协方差 → 主轴角
  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (cls[y * width + x] >= 0) {
        const dx = x - mx;
        const dy = y - my;
        cxx += dx * dx;
        cyy += dy * dy;
        cxy += dx * dy;
      }
    }
  }
  const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  if (Math.abs(angle) > 0.7) return empty; // 倾斜超过 ~40°，不稳

  const cos = Math.cos(angle);
  const sin = Math.sin(angle);

  // 旋转到主轴系，两轮百分位截尾求包围盒
  const project = (): number[][] => {
    const us: number[] = [];
    const vs: number[] = [];
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 2) {
        if (cls[y * width + x] >= 0) {
          const dx = x - mx;
          const dy = y - my;
          us.push(dx * cos + dy * sin);
          vs.push(-dx * sin + dy * cos);
        }
      }
    }
    return [us, vs];
  };
  const percentile = (arr: number[], p: number): number => {
    const sorted = arr.slice().sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  };
  let [us, vs] = project();
  let u0 = percentile(us, 0.02);
  let u1 = percentile(us, 0.98);
  let v0 = percentile(vs, 0.02);
  let v1 = percentile(vs, 0.98);
  // 第二轮：剔除盒外离群点后重算
  const us2: number[] = [];
  const vs2: number[] = [];
  for (let i = 0; i < us.length; i++) {
    if (us[i] >= u0 && us[i] <= u1 && vs[i] >= v0 && vs[i] <= v1) {
      us2.push(us[i]);
      vs2.push(vs[i]);
    }
  }
  if (us2.length > 200) {
    u0 = percentile(us2, 0.01);
    u1 = percentile(us2, 0.99);
    v0 = percentile(vs2, 0.01);
    v1 = percentile(vs2, 0.99);
  }
  const w = u1 - u0;
  const h = v1 - v0;
  if (w < 24 || h < 24) return empty;
  const aspect = Math.abs(w - h) / Math.max(w, h);
  if (aspect > 0.3) return empty;

  const area = w * h;
  const density = us2.length * 4 / area; // 采样步进 2 → ×4
  if (density < 0.55) return empty;

  // 盒中心回到图像坐标
  const uc = (u0 + u1) / 2;
  const vc = (v0 + v1) / 2;
  const cx = mx + uc * cos - vc * sin;
  const cy = my + uc * sin + vc * cos;
  const gridBox: GridBox = { cx, cy, w, h, angle };

  // 九宫格采样：每格取中心 55% 区域做多数表决
  const colors: (Color | null)[] = [];
  const cellConfidence: number[] = [];
  const tally = new Int32Array(6);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      tally.fill(0);
      let total = 0;
      let lumaCell = 0;
      const uStart = u0 + (c + 0.22) * (w / 3);
      const uEnd = u0 + (c + 0.78) * (w / 3);
      const vStart = v0 + (r + 0.22) * (h / 3);
      const vEnd = v0 + (r + 0.78) * (h / 3);
      for (let vv = vStart; vv < vEnd; vv += 1.5) {
        for (let uu = uStart; uu < uEnd; uu += 1.5) {
          const x = Math.round(mx + uu * cos - vv * sin);
          const y = Math.round(my + uu * sin + vv * cos);
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          const id = cls[y * width + x];
          if (id >= 0) {
            tally[id]++;
            total++;
          }
        }
      }
      // 亮度（无论分类与否）
      const pi = (Math.round(cy) * width + Math.round(cx)) * 4;
      lumaSum += (0.299 * data[pi] + 0.587 * data[pi + 1] + 0.114 * data[pi + 2]) / 255;
      if (total < 20) {
        colors.push(null);
        cellConfidence.push(0);
        continue;
      }
      let bestId = -1;
      let bestN = 0;
      for (let k = 0; k < 6; k++) {
        if (tally[k] > bestN) {
          bestN = tally[k];
          bestId = k;
        }
      }
      const conf = bestN / total;
      colors.push(conf >= 0.55 ? COLOR_IDS[bestId] : null);
      cellConfidence.push(conf);
    }
  }

  const ok = colors.every((c) => c !== null);
  const tooSmall = w < width * 0.2;
  const meanLuma = lumaSum / 9;
  return {
    ok,
    colors,
    cellConfidence,
    gridBox,
    fillRatio: density,
    meanLuma,
    coloredRatio,
    tooDark: meanLuma < 0.2,
    tooSmall,
  };
}
