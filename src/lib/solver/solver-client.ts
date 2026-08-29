/**
 * 求解器客户端 — 主线程侧的 Worker 封装。
 *
 * 使用方式：页面加载后调用 `solverClient.init()`（异步初始化求解表），
 * 之后 `solve()` / `scramble()` 返回 Promise。Worker 失败时抛出（不降级，
 * 因为求解是核心路径，直接把错误暴露给调用方）。
 */

import type { Move, CubeState } from '../cube/model';
import type { SolveOutcome } from './solver-core';
import { debugLog, debugStats } from '../../app/debug';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

export class SolverClient {
  private worker: Worker | null = null;
  private ready = false;
  private readyWaiters: (() => void)[] = [];
  private pending = new Map<number, Pending>();
  private nextId = 1;

  init(): void {
    if (this.worker) return;
    const worker = new Worker(new URL('./solver.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === 'initialized') {
        this.ready = true;
        debugStats.solver = '就绪';
        debugLog('solver', '求解表初始化完成');
        for (const fn of this.readyWaiters) fn();
        this.readyWaiters = [];
        return;
      }
      if (msg.type === 'error') {
        console.error('[solver worker]', msg.message);
      }
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      if (msg.type === 'error') {
        pending.reject(new Error(msg.message));
      } else {
        pending.resolve(msg);
      }
    };
    worker.onerror = (event) => {
      console.error('[solver worker] fatal', event.message ?? event);
      debugLog('solver', `Worker 致命错误: ${event.message ?? 'unknown'}`);
    };
    this.worker = worker;
    window.setTimeout(() => {
      if (!this.ready) debugLog('solver', '⚠ 15s 未就绪（Worker 初始化异常？）');
    }, 15000);
  }

  private async send(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.worker) throw new Error('solver worker not initialized');
    if (!this.ready) {
      await new Promise<void>((resolve, reject) => {
        this.readyWaiters.push(resolve);
        window.setTimeout(() => reject(new Error('solver-not-ready-timeout')), 15000);
      });
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker!.postMessage({ type, id, ...payload });
    }) as Promise<Record<string, unknown>>;
  }

  async solve(cells: string, deadlineMs = 10000): Promise<SolveOutcome & { moves: Move[] }> {
    const msg = await this.send('solve', { cells, deadlineMs });
    return msg.outcome as SolveOutcome & { moves: Move[] };
  }

  async scramble(): Promise<{ moves: Move[]; cells: string }> {
    const msg = await this.send('scramble', {});
    return msg as unknown as { moves: Move[]; cells: string };
  }

  get isReady(): boolean {
    return this.ready;
  }
}

export const solverClient = new SolverClient();
