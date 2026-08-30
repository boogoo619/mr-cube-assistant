/**
 * 「双贴纸错色」自动定位实验：
 * 把合法状态随机互换两枚异色贴纸（颜色计数保持 9/9 的真实误分类模型），
 * 然后穷举全部 1431 个贴纸对，看「交换后 validateState 通过」的候选：
 *   1. 正确的那对是否总在候选里；
 *   2. 是否存在多候选歧义（会定位错）。
 */
import {
  type Cell,
  type CubeState,
  randomScramble,
  moveSequenceToState,
  solvedState,
  validateState,
} from '../src/lib/cube/model.ts';

let seed = 9527;
const rng = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

const trials = 400;
let corrupted = 0; // 互换后确实非法（进入排障场景）
let found = 0; // 正确对在候选中
let unique = 0; // 唯一候选且正确
let ambiguous = 0; // 多候选
let wrongUnique = 0; // 唯一候选但不是正确对

for (let t = 0; t < trials; t++) {
  const good = moveSequenceToState(solvedState(), randomScramble(25, rng)) as Cell[];
  // 随机选一对异色贴纸互换
  let i = 0;
  let j = 0;
  for (let a = 0; a < 200; a++) {
    i = Math.floor(rng() * 54);
    j = Math.floor(rng() * 54);
    if (i !== j && good[i] !== good[j]) break;
  }
  if (i === j || good[i] === good[j]) continue;
  const broken = good.slice();
  [broken[i], broken[j]] = [broken[j], broken[i]];

  const v = validateState(broken);
  if (v.ok) continue; // 互换后仍合法（如两面同色对称），不算排障场景
  corrupted++;

  const candidates: [number, number][] = [];
  for (let a = 0; a < 54; a++) {
    for (let b = a + 1; b < 54; b++) {
      if (broken[a] === broken[b]) continue; // 同色互换无意义
      const s = broken.slice();
      [s[a], s[b]] = [s[b], s[a]];
      if (validateState(s).ok) candidates.push([a, b]);
    }
  }
  const correctIn = candidates.some(([a, b]) => (a === i && b === j) || (a === j && b === i));
  if (correctIn) found++;
  if (candidates.length === 1 && correctIn) unique++;
  if (candidates.length > 1) ambiguous++;
  if (candidates.length === 1 && !correctIn) wrongUnique++;
}

console.log(`${trials} 次试验，${corrupted} 次产生非法状态：`);
console.log(`  正确对在候选中: ${found}/${corrupted}`);
console.log(`  唯一命中（可精准定位）: ${unique}/${corrupted}`);
console.log(`  多候选歧义: ${ambiguous}/${corrupted}`);
console.log(`  唯一但修错: ${wrongUnique}/${corrupted}`);
