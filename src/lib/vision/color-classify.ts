/**
 * 像素级颜色分类 — HSV 阈值法（六色 + 未知）。
 * 从旧检测器抽出为公共模块，供点阵检测器与调试工具复用。
 */

import type { Color } from '../cube/model';

const RED_HUE_LOW = 335;
const ORANGE_HIGH = 42;
const YELLOW_HIGH = 78;
const GREEN_HIGH = 172;
const BLUE_HIGH = 270;

export const COLOR_IDS: readonly (Color | null)[] = [
  'white',
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
];

/** RGB [0..255] → 颜色分类；null = 未知 */
export function classifyPixel(r: number, g: number, b: number): Color | null {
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
