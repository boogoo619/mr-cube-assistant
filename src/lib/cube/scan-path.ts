/**
 * 扫描阶段的翻滚路径与采集映射。
 *
 * 约定：虚拟魔方的"朝向"用 24 元旋转群索引 o 表示（局部 → 世界）。
 * 用户站在 +Z 侧；任意时刻"朝向用户的面" = 局部轴 n 满足 o·n = +Z。
 *
 * 引导路径（DESIGN §5.1）：首面任意（o=0）→ 下翻×3（依次扫顶、后、底）
 * → 转体 90°（第五面）→ 再转半圈（第六面）。
 * 每次采集的 3×3 贴纸映射由"当时的朝向"唯一确定（路径传递）：
 * 图像上方对应世界 +Y，图像右方对应世界 +X，投影回局部轴即得行/列方向。
 */

import {
  type Color,
  type CubeState,
  type Vec3,
  composeRotations,
  invertRotation,
  rotateVec,
  rotationsMapping,
  rotationMatrix,
  slotIndexOf,
} from './model';

/** 绕世界 X 轴 +90°（下翻）与绕世界 Y 轴 +90°（左转体）的旋转索引 */
const rotationWithMatrix = (target: readonly (readonly number[])[]): number => {
  for (let i = 0; i < 24; i++) {
    const m = rotationMatrix(i);
    if (
      m[0][0] === target[0][0] &&
      m[0][1] === target[0][1] &&
      m[0][2] === target[0][2] &&
      m[1][0] === target[1][0] &&
      m[1][1] === target[1][1] &&
      m[1][2] === target[1][2] &&
      m[2][0] === target[2][0] &&
      m[2][1] === target[2][1] &&
      m[2][2] === target[2][2]
    ) {
      return i;
    }
  }
  throw new Error('rotation matrix not found');
};

/** Rx(+90°)：(x,y,z) → (x,−z,y) */
export const ROT_DOWN_FLIP = rotationWithMatrix([
  [1, 0, 0],
  [0, 0, -1],
  [0, 1, 0],
]);
/** Ry(+90°)：(x,y,z) → (z,y,−x) */
export const ROT_YAW = rotationWithMatrix([
  [0, 0, 1],
  [0, 1, 0],
  [-1, 0, 0],
]);
export const ROT_YAW_HALF = composeRotations(ROT_YAW, ROT_YAW);

/** 六个采集步骤的虚拟魔方朝向（局部→世界旋转索引） */
export const SCAN_ORIENTATIONS: readonly number[] = (() => {
  const list: number[] = [0];
  const steps = [ROT_DOWN_FLIP, ROT_DOWN_FLIP, ROT_DOWN_FLIP, ROT_YAW, ROT_YAW_HALF];
  for (const step of steps) {
    // 世界系新一步作用在旧朝向之后：composeRotations(旧, 新) = 先旧再新
    list.push(composeRotations(list[list.length - 1], step));
  }
  return list;
})();

/** 朝向 o 下朝向用户(+Z)的局部面法向 */
export const facingAxisOf = (o: number): Vec3 =>
  rotateVec(invertRotation(o), [0, 0, 1]);

export interface CaptureMapping {
  /** 朝向用户的局部面法向 */
  faceNormal: Vec3;
  /** 图像"上"对应的局部轴；"右"对应的局部轴 */
  upAxis: Vec3;
  rightAxis: Vec3;
  /** 行优先（自图像左上起）的 9 个贴纸槽位索引 */
  slotIndices: readonly number[];
}

/** 由朝向 o 推导采集映射：图像 (r,c) → 贴纸槽位。 */
export function captureMappingOf(o: number): CaptureMapping {
  const inv = invertRotation(o);
  const n = rotateVec(inv, [0, 0, 1]);
  const up = rotateVec(inv, [0, 1, 0]);
  const right = rotateVec(inv, [1, 0, 0]);
  const slots: number[] = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const pos: Vec3 = [
        n[0] + (c - 1) * right[0] + (1 - r) * up[0],
        n[1] + (c - 1) * right[1] + (1 - r) * up[1],
        n[2] + (c - 1) * right[2] + (1 - r) * up[2],
      ];
      const idx = slotIndexOf(pos, n);
      if (idx === undefined) throw new Error('capture mapping: slot not found');
      slots.push(idx);
    }
  }
  return { faceNormal: n, upAxis: up, rightAxis: right, slotIndices: slots };
}

/** 把一次采集的 9 色（行优先）写入状态数组 */
export function writeCapture(
  state: (Color | null)[],
  mapping: CaptureMapping,
  colors: readonly Color[],
): void {
  for (let i = 0; i < 9; i++) state[mapping.slotIndices[i]] = colors[i];
}

/** 局部轴 n 的中心贴纸颜色 */
export const centerColorOfAxis = (state: CubeState, n: Vec3): Color | null => {
  const idx = slotIndexOf(n, n);
  return idx === undefined ? null : state[idx];
};

/**
 * 由中心色推导"局部坐标系 → 标准呈现坐标系（绿前白顶红右）"的整体旋转 Rg。
 * 要求六面中心色与标准配色刚体一致；不一致返回 undefined（交由校验兜底）。
 */
export function standardFrameRotation(state: CubeState): number | undefined {
  const axisOfCenter = (want: Color): Vec3 | undefined => {
    for (const n of [
      [0, 1, 0],
      [1, 0, 0],
      [0, 0, 1],
      [0, -1, 0],
      [-1, 0, 0],
      [0, 0, -1],
    ] as Vec3[]) {
      if (centerColorOfAxis(state, n) === want) return n;
    }
    return undefined;
  };
  const nWhite = axisOfCenter('white');
  const nGreen = axisOfCenter('green');
  const nRed = axisOfCenter('red');
  if (!nWhite || !nGreen || !nRed) return undefined;
  for (let rg = 0; rg < 24; rg++) {
    const w = rotateVec(rg, nWhite);
    const g = rotateVec(rg, nGreen);
    const r = rotateVec(rg, nRed);
    if (w[1] === 1 && g[2] === 1 && r[0] === 1) return rg;
  }
  return undefined;
}

/** 把可疑局部面 n 转到朝向用户的朝向索引（重扫引导用） */
export function orientationToShowAxis(n: Vec3): number {
  const candidates = rotationsMapping(n, [0, 0, 1]);
  if (candidates.length === 0) throw new Error('no orientation maps axis to +Z');
  return candidates[0];
}
