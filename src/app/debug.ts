/**
 * 调试日志与统计 — 环形缓冲 + 头显 HUD 数据源。
 * 所有关键事件同时打到 console（供 ADB 远程调试）与 HUD。
 */

export interface DebugStats {
  fps: number;
  phase: string;
  scan: string;
  cam: string;
  det: string;
  solver: string;
  follow: string;
  /** 最近一次六面校验的结论（粘性显示，直到下次校验覆盖） */
  validation: string;
}

export const debugStats: DebugStats = {
  fps: 0,
  phase: '-',
  scan: '-',
  cam: '-',
  det: '-',
  solver: '-',
  follow: '-',
  validation: '未运行',
};

const RING_SIZE = 14;
export const debugLines: string[] = [];
let hudDirty = true;

export const isHudDirty = (): boolean => hudDirty;
export const clearHudDirty = (): void => {
  hudDirty = false;
};

export const debugLog = (tag: string, msg: string): void => {
  const line = `[${tag}] ${msg}`;
  console.info(`[mf] ${line}`);
  debugLines.push(line);
  if (debugLines.length > RING_SIZE) debugLines.shift();
  hudDirty = true;
};

/** 简易断言保护：包装事件回调，异常时记录并恢复 busy 等状态 */
export const guard = (tag: string, fn: () => void, onCatch?: (e: unknown) => void): void => {
  try {
    fn();
  } catch (e) {
    debugLog(tag, `异常: ${e instanceof Error ? e.message : String(e)}`);
    console.error(`[mf][${tag}]`, e);
    onCatch?.(e);
  }
};
