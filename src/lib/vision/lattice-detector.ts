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
import { COLOR_IDS, classifyPixel, grayWorldGains } from './color-classify';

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
}

// ---- 调参常量（320×240 基准） -------------------------------------------

const MIN_CELL_AREA = 9;
const MAX_COMPONENT_AREA_RATIO = 0.25;
const OWN_ASPECT_MAX = 0.65;
const OWN_FILL_MIN = 0.35;
const SEED_COUNT = 6;
const PRIOR_SEED_COUNT = 3;
const NEIGHBOR_HYPOTHESES = 6;
/** 尺寸档入选条件与数量 */
const AREA_BAND_MIN_COUNT = 5;
const AREA_BAND_MAX = 4;
const POOL_SIZE = 56;
const NEAREST_DIST_MAX = 4.5; // × √seedArea
const MATCH_RADIUS = 0.42; // × pitch
const AREA_MATCH_LO = 0.18;
const AREA_MATCH_HI = 4.5;
const MIN_MATCHES = 7;
const SAMPLE_RADIUS = 0.3; // × pitch
const CELL_MIN_PIXELS = 8;
const CELL_CONF_MIN = 0.55;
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

/** 同色 4-连通域：返回带统计的组件列表（未过滤） */
function connectedComponents(
  pd: PixelData,
  cls: Int8Array,
): Component[] {
  const { width, height } = pd;
  const n = width * height;
  const labels = new Int32Array(n).fill(0);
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
  p: Vec2,
  tol: number,
  refArea: number,
): boolean {
  for (const c of comps) {
    if (c.area < AREA_MATCH_LO * refArea || c.area > AREA_MATCH_HI * refArea) continue;
    if (Math.hypot(c.cx - p.x, c.cy - p.y) < tol) return true;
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
  const used = new Set<number>();
  const pitch = latticePitch(l);
  const tol = MATCH_RADIUS * pitch;
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3; i++) {
      const c = cellCenter(l, i, j);
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let k = 0; k < comps.length; k++) {
        if (used.has(k)) continue;
        const comp = comps[k];
        if (comp.area < AREA_MATCH_LO * refArea || comp.area > AREA_MATCH_HI * refArea) continue;
        const d = Math.hypot(comp.cx - c.x, comp.cy - c.y);
        if (d < tol && d < bestDist) {
          bestDist = d;
          bestIdx = k;
        }
      }
      if (bestIdx >= 0) {
        used.add(bestIdx);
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

export function detectFace(pd: PixelData, prior?: DetectPrior | null): FaceDetection {
  const { width, height, data } = pd;
  const n = width * height;

  // 第一遍：通道均值 → 灰世界白平衡增益（消除环境光色偏，
  // 暖光下白色不落黄区是白/黄判定的关键）
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumR += data[i * 4];
    sumG += data[i * 4 + 1];
    sumB += data[i * 4 + 2];
  }
  // 灰世界修色偏（不做亮度增益：会把整帧传感器噪点放进分类器）
  const [gr, gg, gb] = grayWorldGains(sumR, sumG, sumB, n);

  // 第二遍：归一化后分类
  const cls = new Int8Array(n).fill(-1);
  let colored = 0;
  for (let i = 0; i < n; i++) {
    const c = classifyPixel(
      data[i * 4] * gr,
      data[i * 4 + 1] * gg,
      data[i * 4 + 2] * gb,
    );
    if (c) {
      cls[i] = COLOR_IDS.indexOf(c);
      colored++;
    }
  }

  const empty: FaceDetection = {
    ok: false,
    colors: Array(9).fill(null),
    cellConfidence: Array(9).fill(0),
    gridBox: null,
    components: 0,
    componentsRaw: 0,
    fillRatio: 0,
    meanLuma: 0,
    coloredRatio: colored / n,
    tooDark: false,
    tooSmall: false,
  };

  // 候选贴纸块：连通域 + 自身形状过滤
  const all = connectedComponents(pd, cls);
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
  if (comps.length < MIN_MATCHES) {
    empty.components = comps.length;
    empty.componentsRaw = comps.length;
    return empty;
  }
  comps.sort((a, b) => b.area - a.area);

  // 真机背景杂物会产生 100~200 个"像方块"的块，若候选池只取
  // 面积最大的几十个，贴纸可能根本进不了池（格恒为 0 的根因）。
  // 策略：按尺寸档分组（魔方签名 = 同尺寸团体），每个入选档的
  // 大块强制进入候选池并贡献种子；全场最大块兜底；先验种子跟踪加速。
  const rawComponents = comps.length;
  const bands = selectSizeBands(comps);
  const poolSet = new Set<Component>(comps.slice(0, 10));
  for (const band of bands) {
    for (const c of band.members.slice(0, 10)) poolSet.add(c);
  }
  const pool = [...poolSet].sort((a, b) => b.area - a.area).slice(0, POOL_SIZE);
  empty.components = pool.length;
  empty.componentsRaw = rawComponents;

  const seeds: Component[] = [];
  for (const c of comps.slice(0, 2)) {
    if (!seeds.includes(c)) seeds.push(c);
  }
  for (const band of bands) {
    // 每档前 3 名都做种子：档内最大块可能是混进来的大杂物，
    // 只给档主一次机会会让整档的贴纸全部错过种子位
    for (const c of band.members.slice(0, 3)) {
      if (!seeds.includes(c)) seeds.push(c);
    }
  }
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

  for (const seed of seeds) {
    // 多邻居假设：不再只信"最近的一个邻居"定轴向与格距 ——
    // 杂物残留时最近的常是背景块，轴向猜错则该种子全废。
    // 取最近的 NEIGHBOR_HYPOTHESES 个邻居逐个试探（近者优先）。
    const distMax = NEAREST_DIST_MAX * Math.sqrt(seed.area);
    const neighbors = pool
      .filter((c) => c !== seed)
      .map((c) => ({ c, d: Math.hypot(c.cx - seed.cx, c.cy - seed.cy) }))
      .filter((e) => e.d > PITCH_MIN && e.d < distMax)
      .sort((a, b) => a.d - b.d)
      .slice(0, NEIGHBOR_HYPOTHESES);

    for (const nb of neighbors) {
      const pitch0 = nb.d;
      const ax = (nb.c.cx - seed.cx) / pitch0;
      const ay = (nb.c.cy - seed.cy) / pitch0;
      for (const sign of [1, -1]) {
        const bx = -ay * sign;
        const by = ax * sign;
        for (let ox = -1; ox <= 1; ox++) {
          for (let oy = -1; oy <= 1; oy++) {
            const l0: Lattice = {
              ox: seed.cx - ox * pitch0 * ax - oy * pitch0 * bx,
              oy: seed.cy - oy * pitch0 * ay - oy * pitch0 * by,
              ux: pitch0 * ax,
              uy: pitch0 * ay,
              vx: pitch0 * bx,
              vy: pitch0 * by,
            };
            // 廉价预检：中心格附近必须有面积相仿的块，绝大多数
            // 垃圾假设在此出局，不做整套 9 格匹配
            if (!hasComponentNear(pool, cellCenter(l0, 1, 1), MATCH_RADIUS * pitch0, seed.area)) {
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
            // 评分：命中数 × 面积一致性 × 先验连续性（与上帧点阵贴近加分，
            // 抑制噪声点阵与真点阵之间来回跳导致的格子频闪）
            const areas = finalMatches.map((m) => m.comp.area);
            const meanArea = areas.reduce((a, b) => a + b, 0) / areas.length;
            const varArea =
              areas.reduce((a, b) => a + (b - meanArea) ** 2, 0) / areas.length;
            const consistency = varArea > 0 ? meanArea / Math.sqrt(varArea) : 10;
            let score = m1 * 10 + Math.min(consistency, 10);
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

  // 读色：先规范化轴向（u→右 / v→下），再按精修点阵逐格采样
  const l = canonicalizeLattice(best.lattice);
  const pitch = latticePitch(l);
  const sampleR = Math.max(1, Math.round(SAMPLE_RADIUS * pitch));
  const colors: (Color | null)[] = [];
  const cellConfidence: number[] = [];
  const tally = new Int32Array(6);
  let lumaSum = 0;
  let lumaCount = 0;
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
          const idx = y * width + x;
          const id = cls[idx];
          if (id >= 0) {
            tally[id]++;
            total++;
          }
        }
      }
      if (total >= CELL_MIN_PIXELS) {
        const pi = (y0 * width + x0) * 4;
        lumaSum += (0.299 * data[pi] + 0.587 * data[pi + 1] + 0.114 * data[pi + 2]) / 255;
        lumaCount++;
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
    componentsRaw: rawComponents,
    fillRatio: best.matches.length / 9,
    meanLuma,
    coloredRatio: colored / n,
    tooDark: meanLuma < 0.2,
    tooSmall: pitch < PITCH_MIN + 1,
  };
}
