/** follow-flow-system 桩：可变状态供离线场景驱动面板双布局。 */
import type { FollowState } from '../../src/systems/follow-flow-system.ts';

export const flowStubState: FollowState = {
  mode: 'auto',
  stepIndex: 3,
  total: 20,
  speed: 1,
  running: true,
  frozen: false,
  countdown: null,
  celebrating: false,
  canPrev: true,
  canNext: true,
};

/** activate() 路径调用计数，供用例断言“按一次只触发一次” */
export const stubCalls = { setMode: 0, speedStep: 0, next: 0, rescan: 0 };

export let followFlow: {
  getState(): FollowState;
  setSpeed(_i: number): void;
  speedStep(_dir: number): void;
  speedReset(): void;
  setMode(_m: 'auto' | 'manual'): void;
  setPanelExpanded(_v: boolean): void;
  prev(): void;
  next(): void;
  requestRescan(): void;
} = {
  getState: () => flowStubState,
  setSpeed: () => {},
  speedStep: () => {
    stubCalls.speedStep++;
  },
  speedReset: () => {},
  setMode: () => {
    stubCalls.setMode++;
  },
  setPanelExpanded: () => {},
  prev: () => {},
  next(): void {
    stubCalls.next++;
  },
  requestRescan: () => {
    stubCalls.rescan++;
  },
};
