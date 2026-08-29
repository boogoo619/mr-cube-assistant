/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { CameraSystem, World } from '@iwsdk/core';
import projectOptions from 'virtual:iwsdk-project';
import { FlatGate } from './flat-gate.js';
import { Sfx } from './app/sounds.js';
import { solverClient } from './lib/solver/solver-client.js';
import { autoDemo } from './app/state.js';
import { CubeSystem } from './systems/cube-system.js';
import { ViewfinderFlowSystem } from './systems/viewfinder-system.js';
import { ScanFlowSystem } from './systems/scan-flow-system.js';
import { FollowFlowSystem } from './systems/follow-flow-system.js';
import { ControlPanelSystem } from './systems/control-panel-system.js';
import { CelebrationSystem } from './systems/celebration-system.js';
import { KeyboardDebugSystem } from './systems/keyboard-debug-system.js';
import { DiagnosticsSystem } from './systems/diagnostics-system.js';

World.create(
  document.getElementById('scene-container') as HTMLDivElement,
  projectOptions,
).then((world) => {
  Sfx.init(world);
  solverClient.init(); // 求解表后台预热（扫描期间完成）

  // 注册顺序 = 更新顺序：魔方 → 相机/取景器 → 扫描流 → 跟随流 → 控制面板 → 庆祝 → 调试
  world.registerSystem(CubeSystem);
  world.registerSystem(CameraSystem);
  world.registerSystem(ViewfinderFlowSystem);
  world.registerSystem(ScanFlowSystem);
  world.registerSystem(FollowFlowSystem);
  world.registerSystem(ControlPanelSystem);
  world.registerSystem(CelebrationSystem);
  world.registerSystem(KeyboardDebugSystem);
  world.registerSystem(DiagnosticsSystem);

  const keyboardDebug = world.getSystem(KeyboardDebugSystem);
  keyboardDebug?.bindPanel(world.getSystem(ControlPanelSystem)!);

  if (autoDemo.peek()) {
    document.getElementById('gate')?.setAttribute('style', 'display:none');
  } else {
    new FlatGate(world);
  }
});
