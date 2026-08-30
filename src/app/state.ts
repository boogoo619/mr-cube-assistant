/**
 * 跨系统共享的应用状态（信号）与服务单例引用。
 */

import { signal } from '@iwsdk/core';
import type { Color } from '../lib/cube/model';
import type { GridBox } from '../lib/vision/lattice-detector';

export type FlowPhase = 'idle' | 'scanning' | 'following' | 'celebrating';

export const flowPhase = signal<FlowPhase>('idle');

/** 取景器检测结果（ViewfinderSystem 发布，扫描流消费） */
export interface DetectionState {
  /** 当前帧九宫格是否完整有效 */
  ok: boolean;
  colors: (Color | null)[];
  /** 颜色序列已稳定 ≥0.5s（stableColors 为稳定值） */
  stable: boolean;
  stableColors: readonly (Color | null)[] | null;
  /** 取景画面内是否有魔方轮廓 */
  seen: boolean;
  tooDark: boolean;
  tooSmall: boolean;
  gridBox: GridBox | null;
}

export const detection = signal<DetectionState>({
  ok: false,
  colors: Array(9).fill(null),
  stable: false,
  stableColors: null,
  seen: false,
  tooDark: false,
  tooSmall: false,
  gridBox: null,
});

/** 扫描到的面数（进度即魔方本身，这里仅供调试 HUD） */
export const scannedFaces = signal(0);

/** 扫描进入基准锁定阶段（autodemo 由此跳过相机检测） */
export const scanBaselineReady = signal(false);

/** 求解状态 */
export const solutionReady = signal(false);
export const solvingBusy = signal(false);

/** 跟随阶段模式 */
export type PlayMode = 'auto' | 'manual';
export const followMode = signal<PlayMode>('auto');
export const panelExpanded = signal(false);

/** 用户显示开关（校准环节手背面板切换）：只停渲染，不影响采集与检测 */
export const viewfinderVisible = signal(true);
export const hudVisible = signal(true);

// ---- 跨系统事件（打破系统间循环依赖） ----

import type { Cell, Move } from '../lib/cube/model';

/** 扫描完成（含应用系状态、基准旋转与最优解）→ 跟随系统消费 */
export const scanCompleted = signal<{
  cells: readonly Cell[];
  rg: number;
  moves: readonly Move[];
} | null>(null);

/** 重新扫描请求（tick 计数）→ 扫描系统消费 */
export const rescanRequested = signal(0);

/** 自动演示（autodemo=1）模式下 UI 走简化路径 */
export const autoDemo = signal(false);
