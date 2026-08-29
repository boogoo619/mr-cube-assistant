/**
 * 求解核心 — 在 Worker 中运行（含主线程降级路径）。
 *
 * 输入：54 贴纸颜色序列。流程：
 *   1. 自研几何校验（颜色计数 / 块组合 / 定向 / 奇偶），失败给出可疑面；
 *   2. 多候选求解：对 24 个整体朝向 ρ 分别求解 state_ρ，
 *      共轭回原坐标系（DESIGN §3 择优），按"B 面转最少 → 步数最短"取最优；
 *   3. 每个候选都在几何模型上回验"解完即复原"后才采纳。
 */

import Cube from 'cubejs';
import {
  type Cell,
  type Color,
  type CubeState,
  type Move,
  ROTATION_COUNT,
  applyMoveToState,
  applyRotationToState,
  cloneState,
  conjugateMoves,
  countBackMoves,
  isSolved,
  parseMoveString,
  toKociembaString,
  validateState,
} from '../cube/model';

const COLOR_CHARS: Record<Color, string> = {
  white: 'w',
  red: 'r',
  green: 'g',
  yellow: 'y',
  orange: 'o',
  blue: 'b',
};
const CHAR_COLORS: Record<string, Color> = {
  w: 'white',
  r: 'red',
  g: 'green',
  y: 'yellow',
  o: 'orange',
  b: 'blue',
};

export const cellsToString = (state: CubeState): string =>
  state.map((c) => (c ? COLOR_CHARS[c] : '?')).join('');

export const stringToCells = (s: string): Cell[] =>
  s.split('').map((ch) => CHAR_COLORS[ch] ?? null);

export interface SolveOutcome {
  ok: boolean;
  reason?: string;
  suspectFace?: string;
  moves?: Move[];
  backMoves?: number;
}

/** 初始化求解表（一次性，毫秒~秒级） */
export const initSolver = (): void => {
  Cube.initSolver();
};

/** 校验 + 求解 + 择优。deadlineMs 限制候选搜索总时长。 */
export function solveState(state: CubeState, deadlineMs = 10000): SolveOutcome {
  const validation = validateState(state);
  if (!validation.ok) {
    return {
      ok: false,
      reason: validation.reason,
      suspectFace: validation.suspectFace,
    };
  }

  const start = Date.now();
  let best: { moves: Move[]; back: number } | null = null;

  for (let rho = 0; rho < ROTATION_COUNT; rho++) {
    const rotated = applyRotationToState(state, rho);
    let moves: Move[];
    try {
      const cube = Cube.fromString(toKociembaString(rotated));
      moves = parseMoveString(cube.solve(22));
    } catch {
      continue; // 该朝向求解失败（理论不应发生，兜底跳过）
    }
    const globalMoves = conjugateMoves(moves, rho);
    // 几何回验：按我们的置换表复算必须复原
    const check = cloneState(state);
    for (const m of globalMoves) applyMoveToState(check, m);
    if (!isSolved(check)) continue;

    const back = countBackMoves(globalMoves);
    if (best === null || back < best.back || (back === best.back && globalMoves.length < best.moves.length)) {
      best = { moves: globalMoves, back };
    }
    if (best.back === 0 && best.moves.length <= 20) break; // 已足够优
    if (Date.now() - start > deadlineMs) break;
  }

  if (!best) {
    return { ok: false, reason: 'no-solution' };
  }
  return { ok: true, moves: best.moves, backMoves: best.back };
}
