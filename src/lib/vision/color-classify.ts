/**
 * 像素级颜色分类 — HSV 阈值法（六色 + 未知）。
 *
 * 阈值按"白平衡归一化后"的像素设定：调用方（检测器）先做灰世界增益校正，
 * 消除环境光色偏（暖光下白色不落黄区是白/黄判定的关键）。
 */

import type { Color } from '../cube/model';

const RED_HUE_LOW = 335;
const ORANGE_HIGH = 42;
const YELLOW_HIGH = 78;
const GREEN_HIGH = 172;
const BLUE_HIGH = 270;

/** 白色判定：饱和度上限（暖光残留色偏余量） */
const WHITE_SAT_MAX = 0.34;
/** 白色判定：亮度下限（亮度归一化后为相对值） */
const WHITE_VAL_MIN = 0.38;


export const COLOR_IDS: readonly (Color | null)[] = [
  'white',
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
];

/**
 * RGB [0..255]（已做灰世界色偏校正）→ 颜色分类；null = 未知。
 *
 * vRel = 像素亮度 / 局部背景亮度（黑框为参照的局部对比度，1=与背景持平）：
 * 阴影里的贴纸绝对亮度可低至 0.05，但仍是周围黑框的 2~3 倍 —— 只靠
 * 绝对亮度门槛会把整张贴纸丢进未分类（真机"阴影格凑不满 7/9"根因）。
 * 传 1 可关闭局部救援，退回纯绝对阈值行为。
 *
 * 注意：不做亮度增益 —— 均匀缩放不改变色相/饱和度，唯一受影响的
 * 暗部下限一旦放宽，传感器噪点会被整帧放进来（真机块数飙到 300~400）。
 * 白面 AE 压暗由白色门槛的相对下调覆盖，无需增益。
 */
export function classifyPixelRel(r: number, g: number, b: number, vRel: number): Color | null {
  // 增益后的通道值超出 255 必须削顶（真实传感器同样削顶）：不削顶时
  // 亮白像素的蓝通道"虚高"到 3xx，s/h 被扭曲成蓝 —— 真机照片里
  // 三处高光白贴纸全部误读成蓝的根因
  if (r > 255) r = 255;
  if (g > 255) g = 255;
  if (b > 255) b = 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const v = max / 255;
  if (v < 0.045) return null; // 绝对黑：传感器底噪，任何局部对比都不救
  const d = (max - min) / 255;
  const s = max === 0 ? 0 : d / v;
  const bright = v >= 0.12; // 常规亮度路径
  const rescued = !bright && vRel >= 1.5; // 阴影贴纸：显著亮于局部黑框
  if (!bright && !rescued) return null;
  // 白：低饱和 + 够亮（绝对亮，或显著亮于局部背景的偏色白）。
  // 救援路径放宽到 s≤0.55：阴影里的白贴纸会被环境染出 0.4~0.55 的
  // 饱和度（q2 真机照片白→蓝误读），真蓝贴纸 s≥0.6 不受影响
  if (bright) {
    if (s <= WHITE_SAT_MAX) {
      return v >= WHITE_VAL_MIN ? 'white' : null;
    }
  } else if (s <= 0.55 && vRel >= 2.2) {
    return 'white';
  }
  if (!bright && s < 0.4) return null; // 暗部救援只收高饱和（暗部色相噪声大）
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

/** 兼容入口：不启用局部对比（vRel=1），行为与纯绝对阈值一致 */
export function classifyPixel(r: number, g: number, b: number): Color | null {
  return classifyPixelRel(r, g, b, 1);
}

/** 通道增益钳制范围（避免极端场景放大噪声） */
export const GAIN_MIN = 0.65;
export const GAIN_MAX = 1.55;

/**
 * 灰世界白平衡：整帧通道均值 → 各通道增益（乘到像素上后三通道均值相等）。
 * 返回 [gr, gg, gb]；画面过暗（无可信统计）时返回 [1,1,1]。
 */
export function grayWorldGains(
  sumR: number,
  sumG: number,
  sumB: number,
  count: number,
): [number, number, number] {
  if (count < 500) return [1, 1, 1];
  const mr = sumR / count;
  const mg = sumG / count;
  const mb = sumB / count;
  const avg = (mr + mg + mb) / 3;
  if (avg < 8) return [1, 1, 1]; // 过暗，不校正
  const clamp = (x: number): number => Math.min(GAIN_MAX, Math.max(GAIN_MIN, x));
  return [clamp(avg / mr), clamp(avg / mg), clamp(avg / mb)];
}

