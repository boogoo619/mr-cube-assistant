/// <reference lib="webworker" />
/**
 * 求解 Worker：加载即初始化求解表；消息协议见 solver-client.ts。
 */

import {
  randomScramble,
  moveSequenceToState,
  solvedState,
} from '../cube/model';
import { cellsToString, initSolver, solveState, stringToCells } from './solver-core';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.postMessage({ type: 'ready' });
initSolver();
ctx.postMessage({ type: 'initialized' });

ctx.onmessage = (event: MessageEvent) => {
  const msg = event.data;
  try {
    if (msg.type === 'solve') {
      const outcome = solveState(stringToCells(msg.cells), msg.deadlineMs ?? 10000);
      ctx.postMessage({ type: 'solve-result', id: msg.id, outcome });
    } else if (msg.type === 'scramble') {
      const moves = randomScramble(25);
      const cells = cellsToString(moveSequenceToState(solvedState(), moves));
      ctx.postMessage({ type: 'scramble-result', id: msg.id, moves, cells });
    }
  } catch (error) {
    ctx.postMessage({
      type: 'error',
      id: msg?.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
