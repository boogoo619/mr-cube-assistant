/**
 * 三阶魔方几何模型 — 全部使用整数坐标与整数 90° 旋转矩阵，杜绝浮点误差。
 *
 * 坐标系（与呈现层一致，用户站在 +Z 朝 -Z 看）：
 *   +X 右、+Y 上、+Z 朝向用户。标准配色（速拧 Western 配色）：
 *   F 绿(+Z)、U 白(+Y)、R 红(+X)、B 蓝(-Z)、D 黄(-Y)、L 橙(-X)。
 *
 * 贴纸 = (所在格子坐标 pos ∈ {-1,0,1}³, 朝向 normal ∈ 6 轴)。
 * 54 个贴纸按 [U,R,F,D,L,B] 面、行优先排成 0..53 的固定索引，
 * 与 Kociemba/cubejs 的面贴编号一致。
 */

export type Vec3 = readonly [number, number, number];
export type Color = 'white' | 'red' | 'green' | 'yellow' | 'orange' | 'blue';
export type FaceLetter = 'U' | 'R' | 'F' | 'D' | 'L' | 'B';
/** 一转：face 面、turns 个 90° 顺时针（从该面外侧看）。1=90°, 2=180°, 3=270°(逆 90°) */
export interface Move {
  face: FaceLetter;
  turns: 1 | 2 | 3;
}

export const FACE_LETTERS: readonly FaceLetter[] = ['U', 'R', 'F', 'D', 'L', 'B'];

/** 标准配色：面字母 → 中心块颜色（速拧标准：绿前白顶红右） */
export const STANDARD_CENTER: Readonly<Record<FaceLetter, Color>> = {
  U: 'white',
  R: 'red',
  F: 'green',
  D: 'yellow',
  L: 'orange',
  B: 'blue',
};
export const COLOR_TO_LETTER: Readonly<Record<Color, FaceLetter>> = {
  white: 'U',
  red: 'R',
  green: 'F',
  yellow: 'D',
  orange: 'L',
  blue: 'B',
};

/** 每个面的观察参数（从面外侧看）：法向 n、"上"方向 up、"右"方向 right。
 *  行 r(0..2) 自上而下、列 c(0..2) 自左向右的贴纸位置：
 *  pos = n + (c-1)·right + (1-r)·up
 *  该排布与 Kociemba/cubejs 的 URFDLB 面贴纸编号一一对应。 */
export const FACE_FRAME: Readonly<
  Record<FaceLetter, { n: Vec3; up: Vec3; right: Vec3 }>
> = {
  U: { n: [0, 1, 0], up: [0, 0, -1], right: [1, 0, 0] },
  R: { n: [1, 0, 0], up: [0, 1, 0], right: [0, 0, -1] },
  F: { n: [0, 0, 1], up: [0, 1, 0], right: [1, 0, 0] },
  D: { n: [0, -1, 0], up: [0, 0, 1], right: [1, 0, 0] },
  L: { n: [-1, 0, 0], up: [0, 1, 0], right: [0, 0, 1] },
  B: { n: [0, 0, -1], up: [0, 1, 0], right: [-1, 0, 0] },
};

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];

/** 贴纸槽位 */
export interface StickerSlot {
  index: number;
  face: FaceLetter;
  row: number;
  col: number;
  pos: Vec3;
  normal: Vec3;
}

export const STICKER_SLOTS: readonly StickerSlot[] = (() => {
  const slots: StickerSlot[] = [];
  for (const face of FACE_LETTERS) {
    const { n, up, right } = FACE_FRAME[face];
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        const pos = add(add(n, scale(right, col - 1)), scale(up, 1 - row));
        slots.push({ index: slots.length, face, row, col, pos, normal: n });
      }
    }
  }
  return slots;
})();

export const slotKey = (pos: Vec3, normal: Vec3): string =>
  `${pos[0]},${pos[1]},${pos[2]}|${normal[0]},${normal[1]},${normal[2]}`;

const KEY_TO_INDEX = new Map<string, number>();
for (const s of STICKER_SLOTS) KEY_TO_INDEX.set(slotKey(s.pos, s.normal), s.index);

export const slotIndexOf = (pos: Vec3, normal: Vec3): number | undefined =>
  KEY_TO_INDEX.get(slotKey(pos, normal));

// ---------------------------------------------------------------------------
// 整数 90° 旋转与 24 元旋转群
// ---------------------------------------------------------------------------

const MAT_X: readonly Vec3[] = [
  [1, 0, 0],
  [0, 0, -1],
  [0, 1, 0],
];
const MAT_Y: readonly Vec3[] = [
  [0, 0, 1],
  [0, 1, 0],
  [-1, 0, 0],
];
const MAT_Z: readonly Vec3[] = [
  [0, -1, 0],
  [1, 0, 0],
  [0, 0, 1],
];
type Mat = readonly Vec3[];
const MAT_ID: Mat = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

const matApply = (m: Mat, v: Vec3): Vec3 => [
  dot(m[0], v),
  dot(m[1], v),
  dot(m[2], v),
];
const matMul = (a: Mat, b: Mat): Mat => {
  const out: Vec3[] = [];
  for (let i = 0; i < 3; i++) {
    out.push([
      a[i][0] * b[0][0] + a[i][1] * b[1][0] + a[i][2] * b[2][0],
      a[i][0] * b[0][1] + a[i][1] * b[1][1] + a[i][2] * b[2][1],
      a[i][0] * b[0][2] + a[i][1] * b[1][2] + a[i][2] * b[2][2],
    ]);
  }
  return out;
};
const matInv = (m: Mat): Mat => [
  [m[0][0], m[1][0], m[2][0]],
  [m[0][1], m[1][1], m[2][1]],
  [m[0][2], m[1][2], m[2][2]],
];

const buildPermutation = (mat: Mat): number[] => {
  const perm = new Array<number>(54).fill(-1);
  for (const s of STICKER_SLOTS) {
    const target = slotIndexOf(matApply(mat, s.pos), matApply(mat, s.normal));
    if (target === undefined) throw new Error('invalid rotation permutation');
    perm[target] = s.index;
  }
  return perm;
};

/** 单层转动的置换：只有 pos·n = 1 的 9 枚贴纸随矩阵旋转，其余 45 枚不动。 */
const buildLayerPermutation = (face: FaceLetter, mat: Mat): number[] => {
  const { n } = FACE_FRAME[face];
  const perm = new Array<number>(54).fill(-1);
  for (const s of STICKER_SLOTS) {
    if (s.pos[0] * n[0] + s.pos[1] * n[1] + s.pos[2] * n[2] !== 1) {
      perm[s.index] = s.index;
      continue;
    }
    const target = slotIndexOf(matApply(mat, s.pos), matApply(mat, s.normal));
    if (target === undefined) throw new Error('invalid layer permutation');
    perm[target] = s.index;
  }
  return perm;
};

interface Rotation {
  id: number;
  mat: Mat;
  perm: readonly number[];
}

const ROTATIONS: Rotation[] = (() => {
  const mats: Mat[] = [];
  const seen = new Set<string>();
  const push = (m: Mat) => {
    const key = m.flat().join(',');
    if (seen.has(key)) return;
    seen.add(key);
    mats.push(m);
  };
  push(MAT_ID);
  for (let i = 0; i < mats.length; i++) {
    for (const base of [MAT_X, MAT_Y]) {
      push(matMul(base, mats[i]));
      push(matMul(mats[i], base));
    }
  }
  if (mats.length !== 24) throw new Error(`expected 24 rotations, got ${mats.length}`);
  return mats.map((mat, id) => ({ id, mat, perm: buildPermutation(mat) }));
})();

export const ROTATION_COUNT = ROTATIONS.length;
export const IDENTITY_ROTATION = 0;

const permEquals = (a: readonly number[], b: readonly number[]): boolean => {
  for (let i = 0; i < 54; i++) if (a[i] !== b[i]) return false;
  return true;
};
const findRotationByPerm = (perm: readonly number[]): Rotation => {
  const r = ROTATIONS.find((rot) => permEquals(rot.perm, perm));
  if (!r) throw new Error('rotation not found in group');
  return r;
};

/** 先应用 a 再应用 b（世界系矩阵 = b·a） */
const COMPOSE: number[][] = ROTATIONS.map((a) =>
  ROTATIONS.map((b) => {
    const perm = new Array<number>(54);
    for (let i = 0; i < 54; i++) perm[i] = a.perm[b.perm[i]];
    return findRotationByPerm(perm).id;
  }),
);
const INVERSE: number[] = ROTATIONS.map((a) =>
  ROTATIONS.findIndex((b) => COMPOSE[a.id][b.id] === 0),
);

export const composeRotations = (a: number, b: number): number => COMPOSE[a][b];
export const invertRotation = (a: number): number => INVERSE[a];
export const rotationMatrix = (a: number): Mat => ROTATIONS[a].mat;
export const rotateVec = (a: number, v: Vec3): Vec3 => matApply(ROTATIONS[a].mat, v);

/** 找到把 src 方向映射到 dst 方向的全部旋转索引 */
export const rotationsMapping = (src: Vec3, dst: Vec3): number[] =>
  ROTATIONS.filter((r) => {
    const m = matApply(r.mat, src);
    return m[0] === dst[0] && m[1] === dst[1] && m[2] === dst[2];
  }).map((r) => r.id);

// ---------------------------------------------------------------------------
// 状态与转动
// ---------------------------------------------------------------------------

export const NO_COLOR = null;
export type Cell = Color | null;
export type CubeState = readonly Cell[];

export const cloneState = (s: CubeState): Cell[] => s.slice();

/** 各面 90° 转动的槽位置换：perm[face][turns-1][i] = 源索引（新 i ← 旧 perm[i]） */
const MOVE_PERMS: Record<FaceLetter, [number[], number[], number[]]> = (() => {
  const out = {} as Record<FaceLetter, [number[], number[], number[]]>;
  for (const face of FACE_LETTERS) {
    const { n } = FACE_FRAME[face];
    const axis: Mat = n[0] !== 0 ? MAT_X : n[1] !== 0 ? MAT_Y : MAT_Z;
    const sign = n[0] + n[1] + n[2]; // ±1
    const quarter = (k: number): Mat => {
      const eff = ((sign > 0 ? k : -k) % 4 + 4) % 4;
      let m = MAT_ID;
      for (let i = 0; i < eff; i++) m = matMul(axis, m);
      return m;
    };
    // 顺时针（从面外看）= 绕法向 -90°
    out[face] = [quarter(-1), quarter(-2), quarter(-3)].map((m) =>
      buildLayerPermutation(face, m),
    ) as [number[], number[], number[]];
  }
  return out;
})();

export function applyMoveToState(state: Cell[], move: Move): Cell[] {
  const perm = MOVE_PERMS[move.face][move.turns - 1];
  const src = state.slice();
  for (let i = 0; i < 54; i++) state[i] = src[perm[i]];
  return state;
}

export const moveSequenceToState = (start: CubeState, moves: readonly Move[]): Cell[] => {
  const s = cloneState(start);
  for (const m of moves) applyMoveToState(s, m);
  return s;
};

/** 整体旋转 a 作用于状态（返回新数组） */
export function applyRotationToState(state: CubeState, a: number): Cell[] {
  const perm = ROTATIONS[a].perm;
  const out = new Array<Cell>(54);
  for (let i = 0; i < 54; i++) out[i] = state[perm[i]];
  return out;
}

/** 共轭：ρ 参考系下的解法 → 原参考系（逐手把转动面映射回来） */
export function conjugateMoves(moves: readonly Move[], rho: number): Move[] {
  const rhoInv = invertRotation(rho);
  return moves.map((m) => {
    const mapped = rotateVec(rhoInv, FACE_FRAME[m.face].n);
    const face = FACE_LETTERS.find((f) => {
      const fn = FACE_FRAME[f].n;
      return fn[0] === mapped[0] && fn[1] === mapped[1] && fn[2] === mapped[2];
    });
    if (!face) throw new Error('conjugate: mapped normal is not a face');
    return { face, turns: m.turns };
  });
}

export const solvedState = (): Cell[] =>
  STICKER_SLOTS.map((s) => STANDARD_CENTER[s.face]);

export const isSolved = (state: CubeState): boolean => {
  for (const face of FACE_LETTERS) {
    const { n } = FACE_FRAME[face];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const idx = faceletIndex(face, r, c);
        if (state[idx] !== state[faceletIndex(face, 1, 1)]) return false;
      }
    }
  }
  return true;
};

/** 面 face 上 (row, col) 的槽位索引 */
export function faceletIndex(face: FaceLetter, row: number, col: number): number {
  const base = FACE_LETTERS.indexOf(face) * 9;
  return base + row * 3 + col;
}

// ---------------------------------------------------------------------------
// Kociemba/cubejs 字符串
// ---------------------------------------------------------------------------

/** 生成 solver 需要的 54 字符面贴串（URFDLB 顺序，字母按中心色映射）。 */
export function toKociembaString(state: CubeState): string {
  const letterOf = new Map<Color, string>();
  for (const face of FACE_LETTERS) {
    const centerIdx = faceletIndex(face, 1, 1);
    const center = state[centerIdx];
    if (!center) throw new Error('toKociembaString: center sticker missing');
    if (letterOf.has(center)) throw new Error('duplicate center color');
    letterOf.set(center, face);
  }
  return state.map((cell) => (cell ? letterOf.get(cell)! : '?')).join('');
}

export function parseMoveString(str: string): Move[] {
  const out: Move[] = [];
  for (const token of str.trim().split(/\s+/u)) {
    if (!token) continue;
    const face = token[0] as FaceLetter;
    if (!FACE_LETTERS.includes(face)) throw new Error(`bad move token: ${token}`);
    const suffix = token.slice(1);
    const turns: 1 | 2 | 3 = suffix === '2' ? 2 : suffix === "'" ? 3 : 1;
    out.push({ face, turns });
  }
  return out;
}

export const moveToString = (moves: readonly Move[]): string =>
  moves
    .map((m) => `${m.face}${m.turns === 2 ? '2' : m.turns === 3 ? "'" : ''}`)
    .join(' ');

export const countBackMoves = (moves: readonly Move[]): number =>
  moves.filter((m) => m.face === 'B').length;

// ---------------------------------------------------------------------------
// 块（角/棱）的规范槽位序 — 与 Kociemba 的 cornerFacelet/edgeFacelet 同构
// ---------------------------------------------------------------------------

interface CornerSlotInfo {
  /** 三个贴纸槽位索引，规范序：竖直(±Y)贴纸在前，其余两个按"从角外部看顺时针"排列 */
  slots: [number, number, number];
  normals: [Vec3, Vec3, Vec3];
  pos: Vec3;
}
interface EdgeSlotInfo {
  /** 两个贴纸槽位索引，规范序：U/D 面贴纸在前，其次 F/B，最后 R/L */
  slots: [number, number];
  normals: [Vec3, Vec3];
  pos: Vec3;
}

const faceClass = (n: Vec3): number =>
  n[1] !== 0 ? 0 : n[2] !== 0 ? 1 : 2; // U/D=0, F/B=1, R/L=2

const vecEq = (a: Vec3, b: Vec3): boolean =>
  a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

const faceOfNormal = (n: Vec3): FaceLetter => {
  const f = FACE_LETTERS.find((x) => vecEq(FACE_FRAME[x].n, n));
  if (!f) throw new Error('not a face normal');
  return f;
};

const CORNER_SLOTS: CornerSlotInfo[] = [];
const EDGE_SLOTS: EdgeSlotInfo[] = [];

for (let x = -1; x <= 1; x++) {
  for (let y = -1; y <= 1; y++) {
    for (let z = -1; z <= 1; z++) {
      const pos: Vec3 = [x, y, z];
      const nz = [x !== 0, y !== 0, z !== 0].filter(Boolean).length;
      if (nz === 0 || nz === 1) continue; // 核心 / 面心：无块
      const stickers = STICKER_SLOTS.filter((s) => vecEq(s.pos, pos));
      if (nz === 3) {
        // 角块：竖直法向在前 a；b,c 使 (a,b,c) 从角外看为顺时针：
        // (a×b)·pos < 0
        const vertical = stickers.find((s) => s.normal[1] !== 0)!;
        const rest = stickers.filter((s) => s !== vertical);
        const [p, q] = rest;
        const cross: Vec3 = [
          vertical.normal[1] * p.normal[2] - vertical.normal[2] * p.normal[1],
          vertical.normal[2] * p.normal[0] - vertical.normal[0] * p.normal[2],
          vertical.normal[0] * p.normal[1] - vertical.normal[1] * p.normal[0],
        ];
        const ordered =
          dot(cross, pos) < 0 ? [p, q] : [q, p];
        CORNER_SLOTS.push({
          slots: [vertical.index, ordered[0].index, ordered[1].index],
          normals: [vertical.normal, ordered[0].normal, ordered[1].normal],
          pos,
        });
      } else {
        // 棱块：U/D 贴纸在前，其次 F/B，最后 R/L
        const sorted = stickers
          .slice()
          .sort((a, b) => faceClass(a.normal) - faceClass(b.normal));
        EDGE_SLOTS.push({
          slots: [sorted[0].index, sorted[1].index],
          normals: [sorted[0].normal, sorted[1].normal],
          pos,
        });
      }
    }
  }
}

if (CORNER_SLOTS.length !== 8) throw new Error('corner slot count != 8');
if (EDGE_SLOTS.length !== 12) throw new Error('edge slot count != 12');

/** 规范角块序样例校验：角 (+1,+1,+1) 的序应为 [U, R, F]（与 Kociemba 同构） */
{
  const urf = CORNER_SLOTS.find((c) => vecEq(c.pos, [1, 1, 1]));
  if (
    !urf ||
    !vecEq(urf.normals[0], [0, 1, 0]) ||
    !vecEq(urf.normals[1], [1, 0, 0]) ||
    !vecEq(urf.normals[2], [0, 0, 1])
  ) {
    throw new Error('corner canonical order mismatch at URF');
  }
}

// ---------------------------------------------------------------------------
// 合法性校验
// ---------------------------------------------------------------------------

export interface ValidationResult {
  ok: boolean;
  reason?:
    | 'color-count'
    | 'corner-piece'
    | 'edge-piece'
    | 'corner-twist'
    | 'edge-flip'
    | 'parity';
  /** 最可疑的面（单面重扫提示用）：非法块触碰最多的面 */
  suspectFace?: FaceLetter;
}

const permParity = (perm: number[]): number => {
  let swaps = 0;
  const p = perm.slice();
  for (let i = 0; i < p.length; i++) {
    while (p[i] !== i) {
      const j = p[i];
      p[i] = p[j];
      p[j] = j;
      swaps++;
    }
  }
  return swaps % 2;
};

/**
 * 六面中心块的"标准面"置换奇偶。
 *
 * 角块置换在整体旋转下恒为偶（立方体旋转群作用于 8 个顶点恒为偶置换），
 * 而棱块置换奇偶会随整体旋转翻转；中心块置换奇偶恰好与棱块置换奇偶相等，
 * 因此用它做补偿项即可让奇偶校验对整体朝向不变。
 */
const centerParity = (state: CubeState): number => {
  const perm: number[] = [];
  for (const face of FACE_LETTERS) {
    const color = state[faceletIndex(face, 1, 1)];
    if (!color) return 1; // 防御：颜色计数检查已保证非空，正常不会走到
    perm.push(FACE_LETTERS.indexOf(COLOR_TO_LETTER[color]));
  }
  return permParity(perm);
};

export function validateState(state: CubeState): ValidationResult {
  // 1) 颜色计数：每种 9 个
  const counts = new Map<Color, number>();
  for (const cell of state) {
    if (!cell) return { ok: false, reason: 'color-count' };
    counts.set(cell, (counts.get(cell) ?? 0) + 1);
  }
  if (counts.size !== 6) return { ok: false, reason: 'color-count' };
  for (const [, n] of counts) {
    if (n !== 9) return { ok: false, reason: 'color-count' };
  }

  // 角块与棱块：组合唯一、定向不变量、置换奇偶
  const cornerFaces = new Map<FaceLetter, number>();
  const edgeFaces = new Map<FaceLetter, number>();
  const bump = (tally: Map<FaceLetter, number>, slots: number[]) => {
    for (const i of slots) {
      const f = STICKER_SLOTS[i].face;
      tally.set(f, (tally.get(f) ?? 0) + 1);
    }
  };
  const topSuspect = (tally: Map<FaceLetter, number>): FaceLetter | undefined => {
    let best: FaceLetter | undefined;
    let bestN = -1;
    for (const [f, n] of tally) {
      if (n > bestN) {
        best = f;
        bestN = n;
      }
    }
    return best;
  };

  // 2) 角块：以白/黄贴纸为锚定编码块身份（与 cubejs 的 cornerColor 同构），
  //    co = 白/黄贴纸在规范序中的位次；Σco ≡ 0 (mod 3)
  const cornerKeyOf = (colors: Color[]): string => {
    const i = colors.findIndex((c) => c === 'white' || c === 'yellow');
    return [colors[i], colors[(i + 1) % 3], colors[(i + 2) % 3]].join('+');
  };
  const cornerPieces = new Map<string, number>(); // 锚定颜色序 → 家槽位
  CORNER_SLOTS.forEach((cs, i) => {
    cornerPieces.set(
      cornerKeyOf(cs.normals.map((n) => STANDARD_CENTER[faceOfNormal(n)])),
      i,
    );
  });
  const seenCorner = new Set<number>();
  let twistSum = 0;
  const cornerPerm: number[] = [];
  for (const cs of CORNER_SLOTS) {
    const colors = cs.slots.map((i) => state[i]) as Color[];
    const home = cornerPieces.get(cornerKeyOf(colors));
    if (home === undefined || seenCorner.has(home)) {
      bump(cornerFaces, cs.slots);
      return {
        ok: false,
        reason: 'corner-piece',
        suspectFace: topSuspect(cornerFaces),
      };
    }
    seenCorner.add(home);
    cornerPerm.push(home);
    twistSum += colors.findIndex((c) => c === 'white' || c === 'yellow');
  }
  if (twistSum % 3 !== 0) {
    bump(cornerFaces, CORNER_SLOTS.flatMap((cs) => cs.slots));
    return { ok: false, reason: 'corner-twist', suspectFace: topSuspect(cornerFaces) };
  }

  // 3) 棱块：eo = 颜色对相对家槽位规范序是否翻转；Σeo ≡ 0 (mod 2)
  const edgePieceHome = new Map<string, number>(); // 排序颜色对 → 家槽位
  const edgePieceOrdered = new Map<string, [Color, Color]>(); // 排序颜色对 → 规范序颜色
  EDGE_SLOTS.forEach((es, i) => {
    const c1 = STANDARD_CENTER[faceOfNormal(es.normals[0])];
    const c2 = STANDARD_CENTER[faceOfNormal(es.normals[1])];
    const sorted = [c1, c2].slice().sort().join('+');
    edgePieceHome.set(sorted, i);
    edgePieceOrdered.set(sorted, [c1, c2]);
  });
  const seenEdge = new Set<number>();
  let flipSum = 0;
  const edgePerm: number[] = [];
  for (const es of EDGE_SLOTS) {
    const c1 = state[es.slots[0]] as Color;
    const c2 = state[es.slots[1]] as Color;
    const sorted = [c1, c2].slice().sort().join('+');
    const home = edgePieceHome.get(sorted);
    if (home === undefined || seenEdge.has(home)) {
      bump(edgeFaces, es.slots);
      return {
        ok: false,
        reason: 'edge-piece',
        suspectFace: topSuspect(edgeFaces),
      };
    }
    seenEdge.add(home);
    edgePerm.push(home);
    const [p1] = edgePieceOrdered.get(sorted)!;
    flipSum += c1 === p1 ? 0 : 1;
  }
  if (flipSum % 2 !== 0) {
    bump(edgeFaces, EDGE_SLOTS.flatMap((es) => es.slots));
    return { ok: false, reason: 'edge-flip', suspectFace: topSuspect(edgeFaces) };
  }

  // 4) 置换奇偶一致（角 XOR 棱 必须等于中心置换奇偶，保证对整体朝向不变）
  if ((permParity(cornerPerm) ^ permParity(edgePerm)) !== centerParity(state)) {
    const all = new Map<FaceLetter, number>(cornerFaces);
    for (const [f, n] of edgeFaces) all.set(f, (all.get(f) ?? 0) + n);
    return { ok: false, reason: 'parity', suspectFace: topSuspect(all) };
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// 随机打乱（demo / 测试用）
// ---------------------------------------------------------------------------

export function randomScramble(length = 25, rng = Math.random): Move[] {
  const moves: Move[] = [];
  let lastFace: FaceLetter | null = null;
  while (moves.length < length) {
    const face = FACE_LETTERS[Math.floor(rng() * 6)];
    if (face === lastFace) continue;
    const turns = (1 + Math.floor(rng() * 3)) as 1 | 2 | 3;
    moves.push({ face, turns });
    lastFace = face;
  }
  return moves;
}
