/**
 * 「单面平面内旋转」自动定位实验：
 * 对合法状态随机选一面旋转 90/180/270°，再用穷举修复搜索
 * （6 面 × 3 种旋转 = 18 个候选）验证：
 *   1. 正确的修复候选总能通过 validateState；
 *   2. 是否存在"多个候选都合法"的歧义（会误修复）。
 * 若无歧义，说明校验失败时可以自动定位错误面并纠正/精准提示重扫。
 */
import {
  type Cell,
  type CubeState,
  FACE_LETTERS,
  type FaceLetter,
  applyMoveToState,
  cloneState,
  faceletIndex,
  moveSequenceToState,
  randomScramble,
  solvedState,
  validateState,
} from '../src/lib/cube/model.ts';
import { standardFrameRotation } from '../src/lib/cube/scan-path.ts';

const rotateFaceInPlane = (state: CubeState, face: FaceLetter, k: number): Cell[] => {
  const out = state.slice();
  const times = ((k % 4) + 4) % 4;
  let g: (Cell | null)[][] = [0, 1, 2].map((r) => [0, 1, 2].map((c) => state[faceletIndex(face, r, c)]));
  for (let t = 0; t < times; t++) {
    g = [0, 1, 2].map((r) => [0, 1, 2].map((c) => g[2 - c][r])); // 顺时针
  }
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[faceletIndex(face, r, c)] = g[r][c];
  return out;
};

let seed = 424242;
const rng = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

const trials = 300;
let brokenDetected = 0; // 损坏状态确实被校验拒绝
let repairFound = 0; // 正确修复在候选中
let ambiguity = 0; // 多于一个候选合法（歧义）
let wrongRepairOnly = 0; // 唯一合法候选不是正确修复（会修错）

for (let t = 0; t < trials; t++) {
  const good = moveSequenceToState(solvedState(), randomScramble(22, rng));
  if (!validateState(good).ok) throw new Error('基准状态竟不合法');

  const face = FACE_LETTERS[Math.floor(rng() * 6)];
  const k = 1 + Math.floor(rng() * 3); // 1..3
  const broken = rotateFaceInPlane(good, face, k);

  const vBroken = validateState(broken);
  if (!vBroken.ok) brokenDetected++;
  else {
    // 极罕见：旋转后仍合法（如该面纯色）——跳过统计歧义
    repairFound++;
    continue;
  }

  const candidates: { face: FaceLetter; k: number }[] = [];
  for (const f of FACE_LETTERS) {
    for (let kk = 1; kk <= 3; kk++) {
      if (validateState(rotateFaceInPlane(broken, f, kk)).ok) {
        candidates.push({ face: f, k: kk });
      }
    }
  }
  // 正确修复 = 把 broken 再顺时针转 (4-k)%4 次（k 的逆）
  const wantK = ((4 - k) % 4 === 0 ? 4 : (4 - k) % 4) as 1 | 2 | 3;
  const exact = candidates.find((c) => c.face === face && c.k === wantK);
  if (exact) repairFound++;
  if (candidates.length > 1) ambiguity++;
  if (candidates.length === 1 && !exact) wrongRepairOnly++;
  if (t < 3) {
    console.log(
      `  样例${t}: 损坏=${face}×${k * 90}° reason=${vBroken.reason} → 候选=[${candidates
        .map((c) => `${c.face}:${c.k * 90}°`)
        .join(', ')}] 正确=${face}:${(((4 - k) % 4) || 4) * 90}°`,
    );
  }
}

console.log(`\n${trials} 次试验:`);
console.log(`  损坏被校验拒绝: ${brokenDetected}/${trials}`);
console.log(`  正确修复在候选中: ${repairFound}/${trials}`);
console.log(`  存在歧义(多候选合法): ${ambiguity}/${trials}`);
console.log(`  唯一候选且修错: ${wrongRepairOnly}/${trials}`);
