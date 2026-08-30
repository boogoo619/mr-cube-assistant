/**
 * cube-system 的重扫回归桩：VirtualCubeView 用真实实现（three 无头跑），
 * 面板/档位用记录桩 —— 让「重扫后虚拟魔方状态」可以被逐项断言。
 */
import { VirtualCubeView } from '../../src/app/cube-view.ts';
import type { PlacementName } from '../../src/systems/cube-system.ts';

export const cubeView = new VirtualCubeView();

export const hintPanel = {
  texts: [] as string[],
  setText(t: string): void {
    this.texts.push(t);
  },
};

export const countdownPanel = {
  log: [] as string[],
  setText(t: string): void {
    this.log.push(t);
  },
  setOpacity(): void {},
};

export const placementLog: string[] = [];
export const placements = {
  set(name: PlacementName, _animated = true): Promise<void> {
    placementLog.push(name);
    return Promise.resolve();
  },
};
