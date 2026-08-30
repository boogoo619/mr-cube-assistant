/**
 * 求解器关卡离线体检：
 * 对合法状态直接调 solveState（与设备上 worker 内跑的是同一份代码），
 * 验证 24 朝向求解 + 共轭 + 回验链路是否能对合法状态给出 ok=true。
 * 若这里都失败，说明"扫对了也过不去"的根因在求解关卡。
 */
import Cube from 'cubejs';
import {
  moveSequenceToState,
  randomScramble,
  solvedState,
  applyMoveToState,
  isSolved,
  cloneState,
} from '../src/lib/cube/model.ts';
import { solveState, initSolver } from '../src/lib/solver/solver-core.ts';

Cube.initSolver();
console.log('cubejs 求解表初始化完成');

let seed = 777777;
const rng = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

const t0 = Date.now();
let okN = 0;
let failN = 0;
for (let i = 0; i < 5; i++) {
  const moves = randomScramble(25, rng);
  const state = moveSequenceToState(solvedState(), moves);
  const out = solveState(state, 9000);
  // 独立回验：用几何置换表重放解法，必须复原
  let replayOk = false;
  if (out.moves) {
    const check = cloneState(state);
    for (const m of out.moves) applyMoveToState(check, m);
    replayOk = isSolved(check);
  }
  if (out.ok && replayOk) {
    okN++;
    console.log(`  样例${i}: ok 步数=${out.moves.length} B面=${out.backMoves} 耗时=${Date.now() - t0}ms`);
  } else {
    failN++;
    console.log(`  样例${i}: ❌ ok=${out.ok} reason=${out.reason ?? '-'} 回验=${replayOk}`);
  }
}
console.log(`\n结果: ${okN} 成功 / ${failN} 失败（总耗时 ${Date.now() - t0}ms）`);
process.exit(failN === 0 ? 0 : 1);
