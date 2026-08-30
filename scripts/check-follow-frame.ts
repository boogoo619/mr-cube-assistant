/**
 * 跟随阶段坐标系一致性审计：
 * 验证"虚拟魔方视觉转动（turnLayer 语义）"是否与"求解器给出的模型系解法"一致。
 *
 * 关键疑点：求解器在「扫描到的 local 系（cells 所在系）」上求解，得到 local 系
 * moves；而 turnLayer / moveInstruction 把 move 当作「标准呈现系（绿前白顶红右）」
 * 处理（turnLayer 内部用 rg^-1 把标准法向转回 local 轴）。当用户起始持法非标准
 * （rg ≠ identity，即「首面任意」的常态）时二者错位 → 虚拟魔方照做却复原不了。
 */
import {
  type Cell,
  type CubeState,
  type Move,
  FACE_FRAME,
  FACE_LETTERS,
  type FaceLetter,
  applyMoveToState,
  applyRotationToState,
  cloneState,
  invertRotation,
  isSolved,
  moveSequenceToState,
  randomScramble,
  rotateVec,
  solvedState,
  STICKER_SLOTS,
  slotIndexOf,
} from '../src/lib/cube/model.ts';
import {
  SCAN_ORIENTATIONS,
  captureMappingOf,
  standardFrameRotation,
} from '../src/lib/cube/scan-path.ts';
import { solveState, initSolver } from '../src/lib/solver/solver-core.ts';

const faceOfNormal = (n: readonly number[]): FaceLetter => {
  const f = FACE_LETTERS.find(
    (x) =>
      FACE_FRAME[x].n[0] === n[0] &&
      FACE_FRAME[x].n[1] === n[1] &&
      FACE_FRAME[x].n[2] === n[2],
  );
  if (!f) throw new Error('not a face normal');
  return f;
};

/** turnLayer 的纯模型语义：把标准系 move 转回 local 轴选层并旋转。 */
const turnLayerSemantics = (move: Move, rg: number): Move => {
  const localAxis = rotateVec(invertRotation(rg), FACE_FRAME[move.face].n);
  return { face: faceOfNormal(localAxis), turns: move.turns };
};

/** 把 local 系 move 转成标准呈现系 move（用 rg: local→standard）。 */
const toStandardFrame = (move: Move, rg: number): Move => {
  const worldN = rotateVec(rg, FACE_FRAME[move.face].n);
  return { face: faceOfNormal(worldN), turns: move.turns };
};

initSolver();
console.log('cubejs 求解表初始化完成\n');

let seed = 20260830;
const rng = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

let badVisual = 0;
let badFixed = 0;
let badSolver = 0;
let nonIdentity = 0;
const TRIALS = 20;

for (let t = 0; t < TRIALS; t++) {
  // 真实状态（标准系）
  const trueState = moveSequenceToState(solvedState(), randomScramble(20, rng));
  // 用户起始持法 q0（首面任意）
  const q0 = Math.floor(rng() * 24);
  const appState = applyRotationToState(trueState, q0);
  // 逐面采集 → cells（local 系）
  const collected = new Array<Cell>(54).fill(null);
  for (const o of SCAN_ORIENTATIONS) {
    const mapping = captureMappingOf(o);
    const n = mapping.faceNormal;
    for (let i = 0; i < 9; i++) {
      collected[mapping.slotIndices[i]] =
        appState[slotIndexOf(STICKER_SLOTS[mapping.slotIndices[i]].pos, n)!];
    }
  }
  const rg = standardFrameRotation(collected as CubeState);
  if (rg === undefined) throw new Error('rg undefined');
  if (rg !== 0) nonIdentity++;

  // 求解（local 系）→ moves（local 系）
  const out = solveState(collected as CubeState, 9000);
  if (!out.ok || !out.moves) {
    console.log(`  样例${t}: 求解失败 ${out.reason ?? '-'}`);
    badSolver++;
    continue;
  }
  const moves = out.moves;

  // (a) 直接 applyMoveToState（local 系回验）——应当复原（solver 内部已保证）
  {
    const check = cloneState(collected as CubeState);
    for (const m of moves) applyMoveToState(check, m);
    if (!isSolved(check)) {
      badSolver++;
      console.log(`  样例${t}: solver 自身回验失败`);
    }
  }

  // (b) 现状视觉路径：move 被当作标准系，turnLayer 语义 = turnLayerSemantics(m, rg)
  {
    const visual = cloneState(collected as CubeState);
    for (const m of moves) applyMoveToState(visual, turnLayerSemantics(m, rg));
    if (!isSolved(visual)) {
      badVisual++;
      if (t < 3) {
        console.log(
          `  样例${t} (q0=${q0}, rg=${rg}): 现状视觉路径 ❌ 未复原（${moves.length} 步）`,
        );
      }
    }
  }

  // (c) 修复路径 A：moves 先转标准系，再走 turnLayer 语义
  {
    const visual = cloneState(collected as CubeState);
    for (const m of moves) applyMoveToState(visual, turnLayerSemantics(toStandardFrame(m, rg), rg));
    if (!isSolved(visual)) {
      badFixed++;
      console.log(`  样例${t}: 修复路径A ❌ 未复原`);
    }
  }

  // (d) 修复路径 B（线上实际采用的方案）：直接求解标准系状态 → 标准系 moves → turnLayer
  {
    const standardState = applyRotationToState(collected as CubeState, rg);
    const out2 = solveState(standardState, 9000);
    if (!out2.ok || !out2.moves) {
      badFixed++;
      console.log(`  样例${t}: 修复路径B 求解失败`);
      continue;
    }
    const visual = cloneState(collected as CubeState);
    for (const m of out2.moves) applyMoveToState(visual, turnLayerSemantics(m, rg));
    if (!isSolved(visual)) {
      badFixed++;
      console.log(`  样例${t}: 修复路径B ❌ 未复原`);
    }
  }
}

console.log(
  `\n结果（${TRIALS} 次随机持法，其中 rg≠identity ${nonIdentity} 次）:`,
);
console.log(`  solver 自身回验失败: ${badSolver}`);
console.log(`  现状视觉路径未复原: ${badVisual}  ← 这就是 bug`);
console.log(`  修复路径未复原:     ${badFixed}`);

const fail = badSolver > 0 || badFixed > 0;
process.exit(fail ? 1 : 0);
