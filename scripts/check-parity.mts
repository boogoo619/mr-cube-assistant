/**
 * 奇偶校验算法彻底审计：
 * A. permParity 函数体（逐行复制自 model.ts）对照独立参考实现（逆序数法）
 *    十万次随机置换 —— 验证置换数学本身；
 * B. 10000 个真实打乱状态：validateState 必须全部通过（走的是线上真实代码）；
 * C. 已知不可解探针：单棱翻转 / 单角扭转 / 双棱互换 / 双角互换 / 双贴纸互换
 *    → 必须被拒且命中预期原因（同样走线上真实代码）；
 * D. 真实扫描错误模型的失败原因分布：单面平面内旋转、双贴纸错色
 *    → 统计各原因占比，特别是多少比例恰好表现为 parity。
 */
import {
  type Cell,
  type CubeState,
  type Vec3,
  STICKER_SLOTS,
  randomScramble,
  moveSequenceToState,
  solvedState,
  validateState,
} from '../src/lib/cube/model.ts';
import { standardFrameRotation } from '../src/lib/cube/scan-path.ts';

let seed = 20260830;
const rng = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

// ---------------------------------------------------------------------------
// A. permParity（复制自 model.ts:462）vs 逆序数参考实现
// ---------------------------------------------------------------------------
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
const refParity = (perm: number[]): number => {
  let inv = 0;
  for (let i = 0; i < perm.length; i++)
    for (let j = i + 1; j < perm.length; j++) if (perm[i] > perm[j]) inv++;
  return inv % 2;
};
{
  let bad = 0;
  for (let t = 0; t < 100000; t++) {
    const n = 2 + Math.floor(rng() * 30);
    const perm = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    if (permParity(perm) !== refParity(perm)) bad++;
  }
  console.log(`A) permParity vs 逆序数参考：100000 次随机置换，不一致 ${bad} 次`);
  if (bad > 0) process.exit(1);
}

// ---------------------------------------------------------------------------
// 角/棱槽位（与 model.ts 内部推导同构：pos 三个非零=角，两个=棱）
// ---------------------------------------------------------------------------
interface SlotGroup {
  slots: number[]; // 贴纸槽位索引，须与 model.ts 内部规范序一致（探针按位交换，顺序必须对齐）
  pos: Vec3;
}
const faceClass = (n: Vec3): number => (n[1] !== 0 ? 0 : n[2] !== 0 ? 1 : 2);
const corners: SlotGroup[] = [];
const edges: SlotGroup[] = [];
for (let x = -1; x <= 1; x++)
  for (let y = -1; y <= 1; y++)
    for (let z = -1; z <= 1; z++) {
      const nz = [x !== 0, y !== 0, z !== 0].filter(Boolean).length;
      if (nz < 2) continue;
      const stickers = STICKER_SLOTS.filter(
        (s) => s.pos[0] === x && s.pos[1] === y && s.pos[2] === z,
      );
      if (nz === 3) {
        // 规范角块序：竖直(±Y)贴纸在前，其余两个按"从角外看顺时针"（与 model.ts 同构）
        const vertical = stickers.find((s) => s.normal[1] !== 0)!;
        const [p, q] = stickers.filter((s) => s !== vertical);
        const cross: Vec3 = [
          vertical.normal[1] * p.normal[2] - vertical.normal[2] * p.normal[1],
          vertical.normal[2] * p.normal[0] - vertical.normal[0] * p.normal[2],
          vertical.normal[0] * p.normal[1] - vertical.normal[1] * p.normal[0],
        ];
        const ordered =
          cross[0] * x + cross[1] * y + cross[2] * z < 0 ? [p, q] : [q, p];
        corners.push({
          slots: [vertical.index, ordered[0].index, ordered[1].index],
          pos: [x, y, z],
        });
      } else {
        // 规范棱块序：U/D 在前、其次 F/B、最后 R/L（与 model.ts 同构）
        const sorted = stickers
          .slice()
          .sort((a, b) => faceClass(a.normal) - faceClass(b.normal));
        edges.push({ slots: sorted.map((s) => s.index), pos: [x, y, z] });
      }
    }
if (corners.length !== 8 || edges.length !== 12) throw new Error('槽位重建失败');

// ---------------------------------------------------------------------------
// B. 10000 个真实打乱全通过
// ---------------------------------------------------------------------------
{
  let bad = 0;
  for (let i = 0; i < 10000; i++) {
    const st = moveSequenceToState(solvedState(), randomScramble(25, rng));
    const v = validateState(st);
    const rg = standardFrameRotation(st);
    if (!v.ok || rg === undefined) {
      bad++;
      if (bad === 1) console.log(`  首个失败: reason=${v.reason ?? '-'} rg=${rg ?? '-'}`);
    }
  }
  console.log(`B) 10000 个真实打乱状态：误拒 ${bad} 个`);
  if (bad > 0) process.exit(1);
}

// ---------------------------------------------------------------------------
// C. 已知不可解探针（构造在打乱态上，避免纯色面掩盖）
// ---------------------------------------------------------------------------
const mutated = (st: CubeState, fn: (s: Cell[]) => void): Cell[] => {
  const s = st.slice() as Cell[];
  fn(s);
  return s;
};
const probe = (name: string, fn: (s: Cell[]) => void, expect: string): void => {
  const base = moveSequenceToState(solvedState(), randomScramble(25, rng));
  const st = mutated(base, fn);
  const v = validateState(st);
  const ok = !v.ok && v.reason === expect;
  console.log(
    `  ${ok ? '✅' : '❌'} ${name}: reason=${v.reason ?? '(通过!)'} 期望=${expect}`,
  );
  if (!ok) process.exitCode = 1;
};
console.log('C) 不可解探针（每个必须被拒且原因正确）:');
{
  probe(
    '单棱翻转（同一棱两贴纸互换）',
    (s) => {
      const [a, b] = edges[0].slots;
      [s[a], s[b]] = [s[b], s[a]];
    },
    'edge-flip',
  );
  probe(
    '单角扭转（角块三色循环移位）',
    (s) => {
      const [a, b, c] = corners[0].slots;
      const t = s[a];
      s[a] = s[b];
      s[b] = s[c];
      s[c] = t;
    },
    'corner-twist',
  );
  probe(
    '双棱互换（两枚完整棱块对调）',
    (s) => {
      const A = edges[0].slots;
      const B = edges[1].slots;
      A.forEach((slot, i) => {
        [s[slot], s[B[i]]] = [s[B[i]], s[slot]];
      });
    },
    'parity',
  );
  probe(
    '双角互换（两枚完整角块对调）',
    (s) => {
      const A = corners[0].slots;
      const B = corners[1].slots;
      A.forEach((slot, i) => {
        [s[slot], s[B[i]]] = [s[B[i]], s[slot]];
      });
    },
    'parity',
  );
}

// ---------------------------------------------------------------------------
// D. 真实扫描错误模型的失败原因分布
// ---------------------------------------------------------------------------
const tally = (label: string, trials: number, corrupt: (st: Cell[]) => void): void => {
  const counts = new Map<string, number>();
  let passed = 0;
  for (let i = 0; i < trials; i++) {
    const st = moveSequenceToState(solvedState(), randomScramble(25, rng)) as Cell[];
    corrupt(st);
    const v = validateState(st);
    if (v.ok) passed++;
    else counts.set(v.reason ?? '?', (counts.get(v.reason ?? '?') ?? 0) + 1);
  }
  const dist = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k}:${((n / trials) * 100).toFixed(0)}%`)
    .join(' ');
  console.log(`  ${label}（${trials} 次）→ 侥幸通过:${passed} ｜ ${dist}`);
};
console.log('D) 扫描错误模型的报错分布:');
{
  // 单面平面内旋转 90/180/270°（随机面随机角）
  tally('单面平面内旋转', 600, (st) => {
    const faceBase = [0, 9, 18, 27, 36, 45][Math.floor(rng() * 6)];
    const k = 1 + Math.floor(rng() * 3);
    const g: Cell[][] = [0, 1, 2].map((r) => [0, 1, 2].map((c) => st[faceBase + r * 3 + c]));
    for (let t = 0; t < k; t++)
      for (let r = 0; r < 3; r++)
        for (let c = 0; c < 3; c++) st[faceBase + r * 3 + c] = g[2 - c][r];
  });
  // 双贴纸错色互换（颜色计数保持 9/9 的那种）
  tally('双贴纸颜色互换', 600, (st) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const i = Math.floor(rng() * 54);
      const j = Math.floor(rng() * 54);
      if (i !== j && st[i] !== st[j]) {
        [st[i], st[j]] = [st[j], st[i]];
        return;
      }
    }
  });
}
