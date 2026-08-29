/**
 * 单面九宫格检测 v2 — 连通域贴纸块分析 + 3×3 点阵拟合（纯 JS）。
 *
 * 与 v1（全帧彩色像素总包围盒）的本质区别：先用"9 个等大方块排成规整
 * 点阵"这一强结构特征定位魔方，再按拟合出的点阵采样读色 ——
 * 尺度无关（不必凑近）、对背景杂色与手指遮挡免疫（≥7/9 命中即可）。
 *
 * 流程：
 *   1. 逐像素 HSV 分类（color-classify）
 *   2. 同色 4-连通域标记（两遍 union-find）→ 候选贴纸块
 *      （面积/自身长宽比/自身填充率过滤）
 *   3. 点阵假设：种子块 × 最近邻轴向 × 垂直方向 × 9 种种子摆位，
 *      预测 9 格位置匹配候选块，命中 ≥7/9 且中心块存在即认定
 *   4. 最小二乘精修点阵（允许拿歪/轻微透视），复匹配
 *   5. 按精修点阵逐格采样多数表决读色
 */

import type { Color } from '../cube/model';
import {
  COLOR_IDS,
  GAIN_MAX,
  GAIN_MIN,
  classifyPixelIndex,
  grayWorldGains,
} from './color-classify';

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
  /** 点阵 u 轴角度（弧度，含 90° 歧义，仅供叠加层绘制） */
  angle: number;
  /** 单贴纸间距（像素），tooSmall 判据 */
  pitch: number;
}

export interface FaceDetection {
  ok: boolean;
  colors: (Color | null)[];
  cellConfidence: number[];
  gridBox: GridBox | null;
  /** 众数过滤后的候选贴纸块数量（定位层健康度，供 HUD） */
  components: number;
  /** 过滤前的原始块数量（诊断面积众数过滤效果） */
  componentsRaw: number;
  /** 点阵命中格数 / 9 */
  fillRatio: number;
  meanLuma: number;
  coloredRatio: number;
  tooDark: boolean;
  tooSmall: boolean;
}

export interface DetectPrior {
  cx: number;
  cy: number;
  pitch: number;
  /** 点阵 u 轴角度（弧度），供快速路径直接复用上帧点阵方向 */
  angle: number;
}

// ---- 调参常量（320×240 基准） -------------------------------------------

const MIN_CELL_AREA = 9;
const MAX_COMPONENT_AREA_RATIO = 0.25;
const OWN_ASPECT_MAX = 0.65;
const OWN_FILL_MIN = 0.35;
const SEED_COUNT = 6;
const PRIOR_SEED_COUNT = 3;
const NEIGHBOR_HYPOTHESES = 8;
/** 邻居面积相似窗：相邻贴纸 ≈ 同尺寸，优先同尺寸邻居而非任意最近块 */
const NEIGHBOR_AREA_LO = 0.4;
const NEIGHBOR_AREA_HI = 2.5;
/**
 * 占格率下限：真魔方匹配块的平均面积 / 间距² ≥ 此值。
 * 真面约 0.4~0.7；散落背景块拼出的"铺满屏幕巨无霸假格子"仅 ~0.01。
 */
const MIN_CELL_OCCUPANCY = 0.12;
/** 尺寸档入选条件与数量（拿远时贴纸档总面积小，多取几档保证种子覆盖） */
const AREA_BAND_MIN_COUNT = 5;
const AREA_BAND_MAX = 9;
const POOL_SIZE = 72;
const NEAREST_DIST_MAX = 4.5; // × √seedArea
const MATCH_RADIUS = 0.42; // × pitch
const AREA_MATCH_LO = 0.18;
const AREA_MATCH_HI = 6; // 上限放宽带 2 格粘连块（~2-3×单贴纸面积）
const MIN_MATCHES = 7;
const SAMPLE_RADIUS = 0.3; // × pitch
const CELL_MIN_PIXELS = 8;
const CELL_CONF_MIN = 0.55;
/** 局部对比度盒边长：≈ 半张贴纸，盒内均值≈贴纸/黑框混合亮度 */
const CONTRAST_BOX = 8;
/** matchLattice 的占用计数 scratch（模块级复用，避免每次检测分配） */
const matchUsesScratch = new Int32Array(POOL_SIZE + 16);
const matchMaxUseScratch = new Int8Array(POOL_SIZE + 16);
/** 噪点洞回填的邻域票数缓冲（模块级复用，避免每次检测分配） */
const holeCounts = new Int32Array(6);
/** 连通域标签缓冲（模块级复用，避免每帧 300KB 分配 + GC 压力） */
let labelsScratch: Int32Array | null = null;
/** 形态学（腐蚀/洞回填）中转缓冲（模块级复用） */
let morphScratch: Int8Array | null = null;
/** 8×8 局部亮度盒统计缓冲（模块级复用） */
let boxSumScratch: Float32Array | null = null;
let boxCntScratch: Int32Array | null = null;
let boxMeanScratch: Float32Array | null = null;
/** 读色白参考：白贴纸的中性比（min/max）下限；黄色最高约 0.63，白面≥0.7 */
const WHITE_REF_RATIO_MIN = 0.68;
/** 白参考候选的最低亮度（排除暗部黑框/黑缝） */
const WHITE_REF_LUMA_MIN = 40;
const PITCH_MIN = 5;
const PITCH_MAX_REFIT = 2.2; // 精修后格距相对初值倍数上限
const ORTHO_COS_MAX = 0.35; // 精修后两轴须接近正交

// ---- 连通域 -------------------------------------------------------------

interface Component {
  cx: number;
  cy: number;
  area: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** 同色 4-连通域：返回带统计的组件列表（未过滤）；labels 为复用缓冲 */
function connectedComponents(
  pd: PixelData,
  cls: Int8Array,
  labels: Int32Array,
): Component[] {
  const { width, height } = pd;
  const n = width * height;
  labels.fill(0);
  const parent: number[] = [0];
  let next = 0;

  const find = (a: number): number => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    while (parent[a] !== r) {
      const nx = parent[a];
      parent[a] = r;
      a = nx;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const c = cls[i];
      if (c < 0) continue;
      const left = x > 0 ? labels[i - 1] : 0;
      const up = y > 0 ? labels[i - width] : 0;
      const leftSame = x > 0 && cls[i - 1] === c && left > 0;
      const upSame = y > 0 && cls[i - width] === c && up > 0;
      if (leftSame && upSame) {
        labels[i] = left;
        if (left !== up) union(left, up);
      } else if (leftSame) {
        labels[i] = left;
      } else if (upSame) {
        labels[i] = up;
      } else {
        next++;
        parent[next] = next;
        labels[i] = next;
      }
    }
  }

  // 统计
  const stats = new Map<number, { count: number; sx: number; sy: number; a: Component }>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (cls[i] < 0 || labels[i] === 0) continue;
      const root = find(labels[i]);
      let s = stats.get(root);
      if (!s) {
        s = {
          count: 0,
          sx: 0,
          sy: 0,
          a: { cx: 0, cy: 0, area: 0, minX: x, maxX: x, minY: y, maxY: y },
        };
        stats.set(root, s);
      }
      s.count++;
      s.sx += x;
      s.sy += y;
      if (x < s.a.minX) s.a.minX = x;
      if (x > s.a.maxX) s.a.maxX = x;
      if (y < s.a.minY) s.a.minY = y;
      if (y > s.a.maxY) s.a.maxY = y;
    }
  }

  const out: Component[] = [];
  for (const s of stats.values()) {
    s.a.area = s.count;
    s.a.cx = s.sx / s.count;
    s.a.cy = s.sy / s.count;
    out.push(s.a);
  }
  return out;
}

// ---- 点阵 --------------------------------------------------------------

interface Vec2 {
  x: number;
  y: number;
}

interface Lattice {
  ox: number;
  oy: number;
  ux: number;
  uy: number;
  vx: number;
  vy: number;
}

interface Match {
  i: number;
  j: number;
  comp: Component;
}

const cellCenter = (l: Lattice, i: number, j: number): Vec2 => ({
  x: l.ox + i * l.ux + j * l.vx,
  y: l.oy + i * l.uy + j * l.vy,
});

const latticePitch = (l: Lattice): number =>
  (Math.hypot(l.ux, l.uy) + Math.hypot(l.vx, l.vy)) / 2;

/**
 * 点阵规范化：同一组 9 个格子有 8 种等价标号（原点在四角 × 两轴交换）。
 * 统一取"u 尽量指向图像右方、v 尽量指向下方"的那种，
 * 保证输出行主序恒为图像自上而下、自左向右（扫描映射依赖此约定）。
 */
function canonicalizeLattice(l: Lattice): Lattice {
  const transpose = (m: Lattice): Lattice => ({
    ox: m.ox,
    oy: m.oy,
    ux: m.vx,
    uy: m.vy,
    vx: m.ux,
    vy: m.uy,
  });
  const bases = [l, transpose(l)];
  let best = l;
  let bestScore = -Infinity;
  for (const b of bases) {
    const variants: Lattice[] = [
      b,
      { ox: b.ox + 2 * b.ux, oy: b.oy + 2 * b.uy, ux: -b.ux, uy: -b.uy, vx: b.vx, vy: b.vy },
      { ox: b.ox + 2 * b.vx, oy: b.oy + 2 * b.vy, ux: b.ux, uy: b.uy, vx: -b.vx, vy: -b.vy },
      {
        ox: b.ox + 2 * b.ux + 2 * b.vx,
        oy: b.oy + 2 * b.uy + 2 * b.vy,
        ux: -b.ux,
        uy: -b.uy,
        vx: -b.vx,
        vy: -b.vy,
      },
    ];
    for (const v of variants) {
      const score = v.ux + v.vy;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
  }
  return best;
}

/**
 * 尺寸档分组 — 魔方签名是"若干枚同尺寸方块"。
 * 把块按面积分档（档宽 √2，相邻档平滑），选"成员 ≥ AREA_BAND_MIN_COUNT"
 * 且档内总面积最大的前几档。关键原则：**不丢弃任何块** —— 只保证
 * 每个入选尺寸档的大块既是候选池成员又是种子。
 * （教训：按"最密档过滤丢弃"会在杂物比贴纸更密集时反把贴纸扔掉。）
 */
interface SizeBand {
  members: Component[]; // 档内按面积降序
  totalArea: number;
}

/**
 * 档内空间聚簇选种 — 魔方签名是"若干同尺寸块挤在魔方大小的区域内"。
 * 尺寸接近的杂物会和贴纸落进同一档，按"面积前三"选种会被杂物挤占；
 * 改为找档内空间最密集的簇（窗口 ≈ 魔方边长），取簇内大块做种子。
 */
function bandClusterSeeds(band: SizeBand): Component[] {
  const members = band.members; // 已按面积降序
  const medianA = members[Math.floor(members.length / 2)].area;
  const w = 3.2 * Math.sqrt(medianA); // 簇窗口 ≈ 魔方边长
  let bestCenter: Component | null = null;
  let bestCount = 0;
  for (const m of members) {
    let count = 0;
    for (const o of members) {
      if (Math.abs(o.cx - m.cx) <= w && Math.abs(o.cy - m.cy) <= w) count++;
    }
    if (count > bestCount) {
      bestCount = count;
      bestCenter = m;
    }
  }
  if (bestCenter && bestCount >= AREA_BAND_MIN_COUNT) {
    const c = bestCenter;
    // 按离簇心距离取种子：贴纸互相紧邻（≤3 格距），偶入簇的大杂物
    // 离簇心更远，按面积排序会把贴纸再次挤出种子位
    const cluster = members
      .filter((o) => Math.abs(o.cx - c.cx) <= w * 1.2 && Math.abs(o.cy - c.cy) <= w * 1.2)
      .sort(
        (a, b) =>
          Math.hypot(a.cx - c.cx, a.cy - c.cy) - Math.hypot(b.cx - c.cx, b.cy - c.cy),
      );
    return cluster.slice(0, 5);
  }
  return members.slice(0, 3);
}

function selectSizeBands(comps: Component[]): SizeBand[] {
  const bins = new Map<number, Component[]>();
  for (const c of comps) {
    const k = Math.floor(Math.log2(c.area) * 2);
    let arr = bins.get(k);
    if (!arr) {
      arr = [];
      bins.set(k, arr);
    }
    arr.push(c);
  }
  const bands: SizeBand[] = [];
  const seen = new Set<number>();
  for (const k of bins.keys()) {
    if (seen.has(k)) continue;
    const smooth = [
      ...(bins.get(k - 1) ?? []),
      ...(bins.get(k) ?? []),
      ...(bins.get(k + 1) ?? []),
    ];
    if (smooth.length < AREA_BAND_MIN_COUNT) continue;
    // 相邻档会被重复计入，标记后跳过
    seen.add(k);
    seen.add(k - 1);
    seen.add(k + 1);
    const members = smooth.slice().sort((a, b) => b.area - a.area);
    bands.push({
      members,
      totalArea: members.reduce((a, c) => a + c.area, 0),
    });
  }
  bands.sort((a, b) => b.totalArea - a.totalArea);
  return bands.slice(0, AREA_BAND_MAX);
}

/** 廉价预检：某点附近是否有面积相仿的块（过滤垃圾假设，避免整套匹配） */
function hasComponentNear(
  comps: Component[],
  px: number,
  py: number,
  tol: number,
  refArea: number,
): boolean {
  const tol2 = tol * tol;
  const lo = AREA_MATCH_LO * refArea;
  const hi = AREA_MATCH_HI * refArea;
  for (const c of comps) {
    if (c.area < lo || c.area > hi) continue;
    const dx = c.cx - px;
    const dy = c.cy - py;
    if (dx * dx + dy * dy < tol2) return true;
  }
  return false;
}

/** 9 格贪心匹配：每格找距离最近且面积相仿的候选块（每块只用一次） */
function matchLattice(
  l: Lattice,
  comps: Component[],
  refArea: number,
  matchesOut: Match[],
): number {
  matchesOut.length = 0;
  const pitch = latticePitch(l);
  const tol = MATCH_RADIUS * pitch;
  const tol2 = tol * tol;
  const lo = AREA_MATCH_LO * refArea;
  const hi = AREA_MATCH_HI * refArea;
  // 粘连块（同色贴纸被 1~2px 桥焊穿）面积约为单贴纸的 2~3 倍，
  // 质心落在两格之间 —— 允许按面积占用多个格子，配包含式命中
  const uses = matchUsesScratch;
  const maxUse = matchMaxUseScratch;
  uses.fill(0);
  for (let k = 0; k < comps.length && k < maxUse.length; k++) {
    maxUse[k] = Math.max(1, Math.min(3, Math.round(comps[k].area / Math.max(refArea, 1))));
  }
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3; i++) {
      const cx = l.ox + i * l.ux + j * l.vx;
      const cy = l.oy + i * l.uy + j * l.vy;
      let bestIdx = -1;
      let bestDist2 = Infinity;
      for (let k = 0; k < comps.length; k++) {
        if (uses[k] >= maxUse[k]) continue;
        const comp = comps[k];
        if (comp.area < lo || comp.area > hi) continue;
        const dx = comp.cx - cx;
        const dy = comp.cy - cy;
        const d2 = dx * dx + dy * dy;
        // 半径命中，或格心落在块包围盒内（粘连块的质心在两格之间，
        // 但包围盒覆盖两格，按包含关系照样可判这两格"有贴纸"）
        const contained = cx >= comp.minX && cx <= comp.maxX && cy >= comp.minY && cy <= comp.maxY;
        if ((d2 < tol2 || contained) && d2 < bestDist2) {
          bestDist2 = d2;
          bestIdx = k;
        }
      }
      if (bestIdx >= 0) {
        uses[bestIdx]++;
        matchesOut.push({ i, j, comp: comps[bestIdx] });
      }
    }
  }
  return matchesOut.length;
}

/** 用命中的块中心最小二乘重拟合点阵（允许旋转与轻微透视） */
function refitLattice(matches: Match[], l0: Lattice): Lattice | null {
  // X_k = O + i·u + j·v（x 与 y 各解一个 3 参线性最小二乘）
  const solve3 = (rhs: number[]): [number, number, number] | null => {
    // 未知 [O, u, v]，设计行 [1, i, j]
    let s00 = 0;
    let s01 = 0;
    let s02 = 0;
    let s11 = 0;
    let s12 = 0;
    let s22 = 0;
    let r0 = 0;
    let r1 = 0;
    let r2 = 0;
    for (let k = 0; k < matches.length; k++) {
      const i = matches[k].i;
      const j = matches[k].j;
      const b = rhs[k];
      s00 += 1;
      s01 += i;
      s02 += j;
      s11 += i * i;
      s12 += i * j;
      s22 += j * j;
      r0 += b;
      r1 += b * i;
      r2 += b * j;
    }
    // 3×3 克拉默法则
    const m = [
      [s00, s01, s02],
      [s01, s11, s12],
      [s02, s12, s22],
    ];
    const det = (mm: number[][]): number =>
      mm[0][0] * (mm[1][1] * mm[2][2] - mm[1][2] * mm[2][1]) -
      mm[0][1] * (mm[1][0] * mm[2][2] - mm[1][2] * mm[2][0]) +
      mm[0][2] * (mm[1][0] * mm[2][1] - mm[1][1] * mm[2][0]);
    const D = det(m);
    if (Math.abs(D) < 1e-6) return null;
    const solveCol = (col: number): number => {
      const mm = m.map((row) => row.slice());
      for (let r = 0; r < 3; r++) mm[r][col] = [r0, r1, r2][r];
      return det(mm) / D;
    };
    return [solveCol(0), solveCol(1), solveCol(2)] as [number, number, number];
  };

  const sx = solve3(matches.map((m) => m.comp.cx));
  const sy = solve3(matches.map((m) => m.comp.cy));
  if (!sx || !sy) return null;
  const l: Lattice = { ox: sx[0], oy: sy[0], ux: sx[1], uy: sy[1], vx: sx[2], vy: sy[2] };
  // 合理性：格距与正交性
  const p0 = latticePitch({ ox: 0, oy: 0, ux: l0.ux, uy: l0.uy, vx: l0.vx, vy: l0.vy });
  const pu = Math.hypot(l.ux, l.uy);
  const pv = Math.hypot(l.vx, l.vy);
  if (pu < p0 / PITCH_MAX_REFIT || pu > p0 * PITCH_MAX_REFIT) return null;
  if (pv < p0 / PITCH_MAX_REFIT || pv > p0 * PITCH_MAX_REFIT) return null;
  const cos = Math.abs((l.ux * l.vx + l.uy * l.vy) / (pu * pv));
  if (cos > ORTHO_COS_MAX) return null;
  return l;
}

// ---- 主入口 -------------------------------------------------------------

interface PipelineHead {
  gains: [number, number, number];
  /** 8×8 局部亮度盒均值（读色阶段算 vRel 用，与分类遍一致） */
  boxMean: Float32Array;
  cls: Int8Array;
  coloredRatio: number;
  all: Component[];
  comps: Component[];
  bands: ReturnType<typeof selectSizeBands>;
  pool: Component[];
  seeds: Component[];
}

/**
 * 读色白参考增益：用"最白贴纸"（中性比 min/max 最高且够亮）作为白参考
 * 反推各通道增益；找不到白贴纸（如无白面、均匀强暖光把白压到中性比 <
 * 阈值）则回退整帧灰世界增益。
 *
 * 为什么不用整帧灰世界读色：暖色背景（书架/木桌）会让灰世界误判"暖光"，
 * 蓝增益被拉到 1.28，把黄贴纸 (253,253,159) 压成低饱和"白"。
 */
function estimateReadoutGains(
  mr: Float32Array,
  mg: Float32Array,
  mb: Float32Array,
  fallback: [number, number, number],
): [number, number, number] {
  let bestIdx = -1;
  let bestRatio = -1;
  for (let k = 0; k < 9; k++) {
    const r = mr[k];
    const g = mg[k];
    const b = mb[k];
    const mx = Math.max(r, g, b);
    if (mx < WHITE_REF_LUMA_MIN) continue;
    const mn = Math.min(r, g, b);
    const ratio = mn / mx;
    if (ratio > bestRatio) {
      bestRatio = ratio;
      bestIdx = k;
    }
  }
  if (bestIdx >= 0 && bestRatio >= WHITE_REF_RATIO_MIN) {
    const r = mr[bestIdx];
    const g = mg[bestIdx];
    const b = mb[bestIdx];
    const avg = (r + g + b) / 3;
    const clamp = (x: number): number => Math.min(GAIN_MAX, Math.max(GAIN_MIN, x));
    return [clamp(avg / r), clamp(avg / g), clamp(avg / b)];
  }
  return fallback;
}

/** 检测管线前半段：分类 → 连通域 → 形状过滤 → 尺寸档 → 候选池/种子 */
function runPipelineHead(pd: PixelData): PipelineHead {
  const { width, height, data } = pd;
  const n = width * height;

  // 第一遍：通道均值 → 灰世界白平衡增益（消除环境光色偏，
  // 暖光下白色不落黄区是白/黄判定的关键）+ 8×8 局部亮度盒均值
  // （贴纸亮度是相对黑框的局部对比，不是绝对值）
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  const bw = Math.ceil(width / CONTRAST_BOX);
  const bh = Math.ceil(height / CONTRAST_BOX);
  const boxN = bw * bh;
  let boxSum: Float32Array;
  let boxCnt: Int32Array;
  let boxMean: Float32Array;
  if (boxSumScratch && boxCntScratch && boxMeanScratch && boxSumScratch.length >= boxN) {
    boxSum = boxSumScratch;
    boxCnt = boxCntScratch;
    boxMean = boxMeanScratch;
    boxSum.fill(0);
    boxCnt.fill(0);
  } else {
    boxSum = new Float32Array(boxN);
    boxCnt = new Int32Array(boxN);
    boxMean = new Float32Array(boxN);
    boxSumScratch = boxSum;
    boxCntScratch = boxCnt;
    boxMeanScratch = boxMean;
  }
  for (let y = 0; y < height; y++) {
    const brow = ((y / CONTRAST_BOX) | 0) * bw;
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      sumR += r;
      sumG += g;
      sumB += b;
      const bi = brow + ((x / CONTRAST_BOX) | 0);
      boxSum[bi] += 0.299 * r + 0.587 * g + 0.114 * b;
      boxCnt[bi]++;
    }
  }
  // 灰世界修色偏（不做亮度增益：会把整帧传感器噪点放进分类器）
  const [gr, gg, gb] = grayWorldGains(sumR, sumG, sumB, n);
  for (let k = 0; k < boxN; k++) boxMean[k] = boxSum[k] / Math.max(boxCnt[k], 1);

  // 第二遍：归一化 + 局部对比度分类
  const cls = new Int8Array(n).fill(-1);
  let colored = 0;
  for (let y = 0; y < height; y++) {
    const brow = ((y / CONTRAST_BOX) | 0) * bw;
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const r = data[p] * gr;
      const g = data[p + 1] * gg;
      const b = data[p + 2] * gb;
      const bg = boxMean[brow + ((x / CONTRAST_BOX) | 0)];
      const c = classifyPixelIndex(r, g, b, bg);
      if (c >= 0) {
        cls[y * width + x] = c;
        colored++;
      }
    }
  }

  // 形态学两遍合一（旧实现：两次 slice + 两次 set 共 4 次全帧拷贝；
  // 现：一次 copy + 两个就地计算遍，零分配）：
  //   第 1 遍（腐蚀断桥，4 邻域）：cls → morph。贴纸间/面间 1~2px 同色桥
  //     被 JPEG 压缩与边缘误分类焊穿，粘连块质心落在两格之间导致两格全丢。
  //   第 2 遍（噪点洞回填，8 邻域）：morph → cls。高光黑斑会把整张贴纸打成
  //     碎片；规则：未分类像素 8 邻域 ≥7 个同类才采纳（贴纸间 1px 黑缝两侧
  //     同类邻居最多 6 个，不会被填掉、不加剧粘连）。
  let morph = morphScratch;
  if (!morph || morph.length < n) {
    morph = new Int8Array(n);
    morphScratch = morph;
  }
  morph.set(cls);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      const id = cls[i];
      if (id < 0) continue;
      if (
        cls[i - 1] !== id ||
        cls[i + 1] !== id ||
        cls[i - width] !== id ||
        cls[i + width] !== id
      ) {
        morph[i] = -1;
      }
    }
  }
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      const id = morph[i];
      if (id >= 0) {
        cls[i] = id;
        continue;
      }
      cls[i] = -1; // 先落为未分类（被腐蚀掉或原本未分类）
      const counts = holeCounts;
      counts.fill(0);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nid = morph[i + dy * width + dx];
          if (nid >= 0) counts[nid]++;
        }
      }
      for (let cid = 0; cid < 6; cid++) {
        if (counts[cid] >= 7) {
          cls[i] = cid;
          colored++;
          break;
        }
      }
    }
  }

  // 候选贴纸块：连通域 + 自身形状过滤
  let labels = labelsScratch;
  if (!labels || labels.length < n) {
    labels = new Int32Array(n);
    labelsScratch = labels;
  }
  const all = connectedComponents(pd, cls, labels);
  const comps: Component[] = [];
  const maxArea = n * MAX_COMPONENT_AREA_RATIO;
  for (const c of all) {
    const w = c.maxX - c.minX + 1;
    const h = c.maxY - c.minY + 1;
    if (c.area < MIN_CELL_AREA || c.area > maxArea) continue;
    if (w < 3 || h < 3) continue;
    if (Math.abs(w - h) / Math.max(w, h) > OWN_ASPECT_MAX) continue;
    if (c.area / (w * h) < OWN_FILL_MIN) continue;
    comps.push(c);
  }
  comps.sort((a, b) => b.area - a.area);

  // 真机背景杂物会产生 100~200 个"像方块"的块，若候选池只取
  // 面积最大的几十个，贴纸可能根本进不了池（格恒为 0 的根因）。
  // 策略：按尺寸档分组（魔方签名 = 同尺寸团体），每个入选档的
  // 大块强制进入候选池并贡献种子；全场最大块兜底；先验种子跟踪加速。
  const bands = selectSizeBands(comps);
  const poolSet = new Set<Component>(comps.slice(0, 10));
  for (const band of bands) {
    for (const c of band.members.slice(0, 14)) poolSet.add(c);
  }
  const pool = [...poolSet].sort((a, b) => b.area - a.area).slice(0, POOL_SIZE);

  const seeds: Component[] = [];
  for (const c of comps.slice(0, 2)) {
    if (!seeds.includes(c)) seeds.push(c);
  }
  for (const band of bands) {
    // 聚簇选种（同尺寸块挤在一起的才是魔方）+ 档主兜底
    for (const c of [...bandClusterSeeds(band), band.members[0]]) {
      if (!seeds.includes(c)) seeds.push(c);
    }
  }
  return {
    gains: [gr, gg, gb],
    boxMean,
    cls,
    coloredRatio: colored / n,
    all,
    comps,
    bands,
    pool,
    seeds,
  };
}

/** 诊断导出：照片验证脚本取管线中间产物用，不参与运行时检测路径 */
export function debugFacePipeline(pd: PixelData): PipelineHead {
  return runPipelineHead(pd);
}

export function detectFace(pd: PixelData, prior?: DetectPrior | null): FaceDetection {
  const { width, height, data } = pd;
  const head = runPipelineHead(pd);
  const { gains, boxMean, comps, pool, seeds, coloredRatio } = head;

  const empty: FaceDetection = {
    ok: false,
    colors: Array(9).fill(null),
    cellConfidence: Array(9).fill(0),
    gridBox: null,
    components: 0,
    componentsRaw: 0,
    fillRatio: 0,
    meanLuma: 0,
    coloredRatio,
    tooDark: false,
    tooSmall: false,
  };
  if (comps.length < MIN_MATCHES) {
    empty.components = comps.length;
    empty.componentsRaw = comps.length;
    return empty;
  }
  empty.components = pool.length;
  empty.componentsRaw = comps.length;
  if (prior) {
    const byPrior = pool
      .filter((c) => !seeds.includes(c))
      .sort(
        (a, b) =>
          Math.hypot(a.cx - prior.cx, a.cy - prior.cy) -
          Math.hypot(b.cx - prior.cx, b.cy - prior.cy),
      )
      .slice(0, PRIOR_SEED_COUNT);
    seeds.push(...byPrior);
  }

  const matches: Match[] = [];
  let best: { lattice: Lattice; matches: Match[]; score: number } | null = null;

  // 先验快速路径：上帧点阵方向/格距在 1.5s 内时，先按上帧点阵直接
  // 匹配 + 最小二乘精修。稳态扫描（手持不动等稳定判定）绝大多数帧走
  // 这里，省掉整轮"种子×邻居假设×摆位"暴力搜索；未命中则回退暴力
  // 搜索，准确率不受影响。
  if (prior) {
    const pu0 = prior.pitch;
    const ux = Math.cos(prior.angle);
    const uy = Math.sin(prior.angle);
    const refArea = pu0 * pu0 * 0.45;
    const priorLattice: Lattice = {
      ox: prior.cx - pu0 * ux + pu0 * uy,
      oy: prior.cy - pu0 * uy - pu0 * ux,
      ux: pu0 * ux,
      uy: pu0 * uy,
      vx: -pu0 * uy,
      vy: pu0 * ux,
    };
    const pm0 = matchLattice(priorLattice, pool, refArea, matches);
    if (pm0 >= MIN_MATCHES && matches.some((m) => m.i === 1 && m.j === 1)) {
      const refined = refitLattice(matches, priorLattice) ?? priorLattice;
      const pm1: Match[] = [];
      const pcnt = matchLattice(refined, pool, refArea, pm1);
      if (pcnt >= MIN_MATCHES && pm1.some((m) => m.i === 1 && m.j === 1)) {
        const occPitch = latticePitch(refined);
        const occAreas = pm1.map((m) => Math.min(m.comp.area, 2 * occPitch * occPitch));
        const occMean = occAreas.reduce((a, b) => a + b, 0) / Math.max(occAreas.length, 1);
        if (occMean >= MIN_CELL_OCCUPANCY * occPitch * occPitch) {
          best = { lattice: refined, matches: pm1, score: pcnt * 10 };
        }
      }
    }
  }

  if (!best) for (const seed of seeds) {
    // 邻居假设（按间距分箱投票）：真间距有 4 个支持者（四枚相邻贴纸
    // 距离相同），紧贴魔方的杂物间距是孤例 —— 纯"最近 N 个"会让
    // 杂物间距挤掉真间距假设。
    const distMax = NEAREST_DIST_MAX * Math.sqrt(seed.area);
    const candidates = pool
      .filter(
        (c) =>
          c !== seed &&
          c.area >= NEIGHBOR_AREA_LO * seed.area &&
          c.area <= NEIGHBOR_AREA_HI * seed.area,
      )
      .map((c) => ({ c, d: Math.hypot(c.cx - seed.cx, c.cy - seed.cy) }))
      .filter((e) => e.d > PITCH_MIN && e.d < distMax)
      .sort((a, b) => a.d - b.d)
      .slice(0, 16);
    const pitchGroups: { pitch: number; count: number; nb: Component }[] = [];
    for (const e of candidates) {
      const g = pitchGroups.find((g) => Math.abs(g.pitch - e.d) <= 0.12 * g.pitch);
      if (g) {
        g.count++;
      } else {
        pitchGroups.push({ pitch: e.d, count: 1, nb: e.c });
      }
    }
    pitchGroups.sort((a, b) => b.count - a.count || a.pitch - b.pitch);
    const neighbors = pitchGroups.slice(0, NEIGHBOR_HYPOTHESES);

    // 垂直对假设：真魔方的相邻贴纸相对种子构成"等距 + 方向垂直"的
    // 轴对（上/下/左/右）。它直接给出点阵的两个轴，且不会像分箱组
    // 代表那样被同距斜向杂物带偏方向。
    // 间距支持票数：真间距（相邻贴纸）在候选里出现 2~4 次，
    // 杂物偶然凑出的等距对通常只有孤票 —— 有票支持的垂直对优先
    const pitchSupport = (pitch: number): number => {
      let c = 0;
      for (const e of candidates) {
        if (Math.abs(e.d - pitch) <= 0.12 * pitch) c++;
      }
      return c;
    };
    const supportedPairs: { ax: number; ay: number; bx: number; by: number; pitch: number }[] = [];
    const fallbackPairs: { ax: number; ay: number; bx: number; by: number; pitch: number }[] = [];
    for (let a = 0; a < candidates.length; a++) {
      for (let b = a + 1; b < candidates.length; b++) {
        const ea = candidates[a];
        const eb = candidates[b];
        if (Math.abs(ea.d - eb.d) > 0.12 * Math.max(ea.d, eb.d)) continue;
        const pitch = (ea.d + eb.d) / 2;
        if (pitch < PITCH_MIN) continue;
        // 已有相近间距的垂直对则不重复
        const pool2 = pitchSupport(pitch) >= 2 ? supportedPairs : fallbackPairs;
        if (pool2.some((pa) => Math.abs(pa.pitch - pitch) <= 0.12 * pitch)) continue;
        const nax = (ea.c.cx - seed.cx) / ea.d;
        const nay = (ea.c.cy - seed.cy) / ea.d;
        const nbx = (eb.c.cx - seed.cx) / eb.d;
        const nby = (eb.c.cy - seed.cy) / eb.d;
        if (Math.abs(nax * nbx + nay * nby) > 0.35) continue; // 须近垂直
        pool2.push({ ax: nax, ay: nay, bx: nbx, by: nby, pitch });
        if (supportedPairs.length + fallbackPairs.length >= 6) break;
      }
      if (supportedPairs.length + fallbackPairs.length >= 6) break;
    }

    // 有票垂直对 → 孤票垂直对 → 分箱组兜底
    const hypotheses: { ax: number; ay: number; bx: number; by: number; pitch: number }[] = [];
    hypotheses.push(...supportedPairs, ...fallbackPairs);
    for (const g of neighbors) {
      hypotheses.push({
        ax: (g.nb.cx - seed.cx) / g.pitch,
        ay: (g.nb.cy - seed.cy) / g.pitch,
        bx: 0,
        by: 0, // 分箱组保留双垂直向试探（下方 sign 循环）
        pitch: g.pitch,
      });
    }

    for (const nb of hypotheses) {
      const pitch0 = nb.pitch;
      const ax = nb.ax;
      const ay = nb.ay;
      const isPair = nb.bx !== 0 || nb.by !== 0;
      const signs: [number, number][] = isPair ? [[nb.bx, nb.by]] : [[-ay, ax], [ay, -ax]];
      for (const [sbx, sby] of signs) {
        const bx = sbx;
        const by = sby;
        for (let ox = -1; ox <= 1; ox++) {
          for (let oy = -1; oy <= 1; oy++) {
            const l0: Lattice = {
              ox: seed.cx - ox * pitch0 * ax - oy * pitch0 * bx,
              oy: seed.cy - ox * pitch0 * ay - oy * pitch0 * by,
              ux: pitch0 * ax,
              uy: pitch0 * ay,
              vx: pitch0 * bx,
              vy: pitch0 * by,
            };
            // 廉价预检：中心格附近必须有面积相仿的块，绝大多数
            // 垃圾假设在此出局，不做整套 9 格匹配
            if (
              !hasComponentNear(
                pool,
                l0.ox + l0.ux + l0.vx,
                l0.oy + l0.uy + l0.vy,
                MATCH_RADIUS * pitch0,
                seed.area,
              )
            ) {
              continue;
            }
            const m0 = matchLattice(l0, pool, seed.area, matches);
            const centerHit = matches.some((m) => m.i === 1 && m.j === 1);
            if (m0 < MIN_MATCHES || !centerHit) continue;
            const refined = refitLattice(matches, l0);
            const latti = refined ?? l0;
            const finalMatches: Match[] = [];
            const m1 = matchLattice(latti, pool, seed.area, finalMatches);
            if (m1 < MIN_MATCHES || !finalMatches.some((m) => m.i === 1 && m.j === 1)) continue;
            // 占格率：真魔方的匹配块应占满各自格子（面积/间距² ≥ 下限）。
            // 拿远时散落的大背景块会拼出铺满屏幕的巨无霸假格子 ——
            // 其块面积仅为格子的零头，在此出局。
            const occPitch = latticePitch(latti);
            const occAreas = finalMatches.map((m) =>
              Math.min(m.comp.area, 2 * occPitch * occPitch),
            );
            const occMean =
              occAreas.reduce((a, b) => a + b, 0) / Math.max(occAreas.length, 1);
            if (occMean < MIN_CELL_OCCUPANCY * occPitch * occPitch) continue;
            // 评分：命中数 × 面积一致性 × 先验连续性（与上帧点阵贴近加分，
            // 抑制噪声点阵与真点阵之间来回跳导致的格子频闪）
            const areas = finalMatches.map((m) => m.comp.area);
            const meanArea = areas.reduce((a, b) => a + b, 0) / areas.length;
            const varArea =
              areas.reduce((a, b) => a + (b - meanArea) ** 2, 0) / areas.length;
            const consistency = varArea > 0 ? meanArea / Math.sqrt(varArea) : 10;
            // 占格密度入分：9/9 命中+高一致性下真点阵与垃圾点阵可能同分
            // （稀疏大块对抗用例的平局败因），密度是两者最稳定的分离面
            const occRatio = Math.min(occMean / (occPitch * occPitch), 1);
            let score = m1 * 10 + Math.min(consistency, 10) + occRatio * 10;
            if (prior) {
              const cc = cellCenter(latti, 1, 1);
              if (Math.hypot(cc.x - prior.cx, cc.y - prior.cy) < 1.6 * prior.pitch) {
                score += 8;
              }
            }
            if (!best || score > best.score) {
              best = { lattice: latti, matches: finalMatches.slice(), score };
            }
          }
        }
      }
    }
  }

  if (!best) return empty;

  // 读色：先规范化轴向（u→右 / v→下），再按精修点阵逐格采样。
  // 读色用的白平衡与几何分类不同：几何分类沿整帧灰世界（找色块够用），
  // 读色改"最白贴纸自参考"（找不到白贴纸才回退灰世界），见 estimateReadoutGains。
  const l = canonicalizeLattice(best.lattice);
  const pitch = latticePitch(l);
  const sampleR = Math.max(1, Math.round(SAMPLE_RADIUS * pitch));
  const colors: (Color | null)[] = [];
  const cellConfidence: number[] = [];
  const boxW = Math.ceil(width / CONTRAST_BOX);

  // 第一遍：逐格采样原始 RGB 均值 + 亮度（白参考 + meanLuma）
  const cellMeanR = new Float32Array(9);
  const cellMeanG = new Float32Array(9);
  const cellMeanB = new Float32Array(9);
  let lumaSum = 0;
  let lumaCount = 0;
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3; i++) {
      const c = cellCenter(l, i, j);
      const x0 = Math.round(c.x);
      const y0 = Math.round(c.y);
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let lum = 0;
      let cnt = 0;
      for (let dy = -sampleR; dy <= sampleR; dy++) {
        for (let dx = -sampleR; dx <= sampleR; dx++) {
          const x = x0 + dx;
          const y = y0 + dy;
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          const p = (y * width + x) * 4;
          sr += data[p];
          sg += data[p + 1];
          sb += data[p + 2];
          lum += 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
          cnt++;
        }
      }
      const ci = j * 3 + i;
      if (cnt >= CELL_MIN_PIXELS) {
        cellMeanR[ci] = sr / cnt;
        cellMeanG[ci] = sg / cnt;
        cellMeanB[ci] = sb / cnt;
        lumaSum += lum / cnt / 255;
        lumaCount++;
      }
    }
  }

  const [gr2, gg2, gb2] = estimateReadoutGains(cellMeanR, cellMeanG, cellMeanB, gains);

  // 第二遍：用白参考增益重分类逐格采样窗口，多数表决
  const tally = new Int32Array(6);
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3; i++) {
      tally.fill(0);
      let total = 0;
      const c = cellCenter(l, i, j);
      const x0 = Math.round(c.x);
      const y0 = Math.round(c.y);
      for (let dy = -sampleR; dy <= sampleR; dy++) {
        for (let dx = -sampleR; dx <= sampleR; dx++) {
          const x = x0 + dx;
          const y = y0 + dy;
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          const p = (y * width + x) * 4;
          const r = data[p] * gr2;
          const g = data[p + 1] * gg2;
          const b = data[p + 2] * gb2;
          const bg = boxMean[((y / CONTRAST_BOX) | 0) * boxW + ((x / CONTRAST_BOX) | 0)];
          const col = classifyPixelIndex(r, g, b, bg);
          if (col >= 0) {
            tally[col]++;
            total++;
          }
        }
      }
      let bestId = -1;
      let bestN = 0;
      for (let k = 0; k < 6; k++) {
        if (tally[k] > bestN) {
          bestN = tally[k];
          bestId = k;
        }
      }
      const conf = total > 0 ? bestN / total : 0;
      colors.push(conf >= CELL_CONF_MIN && total >= CELL_MIN_PIXELS ? COLOR_IDS[bestId] : null);
      cellConfidence.push(conf);
    }
  }

  const center = cellCenter(l, 1, 1);
  const pu = Math.hypot(l.ux, l.uy);
  const pv = Math.hypot(l.vx, l.vy);
  const gridBox: GridBox = {
    cx: center.x,
    cy: center.y,
    w: pu * 3,
    h: pv * 3,
    angle: Math.atan2(l.uy, l.ux),
    pitch,
  };

  const meanLuma = lumaCount > 0 ? lumaSum / lumaCount : 0;
  return {
    ok: colors.every((c) => c !== null),
    colors,
    cellConfidence,
    gridBox,
    components: pool.length,
    componentsRaw: comps.length,
    fillRatio: best.matches.length / 9,
    meanLuma,
    coloredRatio,
    tooDark: meanLuma < 0.2,
    tooSmall: pitch < PITCH_MIN + 1,
  };
}
