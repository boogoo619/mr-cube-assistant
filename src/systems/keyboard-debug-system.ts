/**
 * KeyboardDebugSystem — 桌面/模拟器调试捷径（真机无键盘输入，不影响产品）。
 * E=面板开合  ←/→=上一步/下一步  A=切模式  1/2/3=速度档
 * S=注入合成扫描  R=重新扫描  C=直接完成
 * ?autodemo=1：全自动演示（合成扫描 → 跟随 → 完成），供浏览器端到端验证。
 */

import { createSystem } from '@iwsdk/core';
import { autoDemo, scanBaselineReady } from '../app/state';
import { solverClient } from '../lib/solver/solver-client';
import { scanFlow, setScanAutoDemo } from './scan-flow-system';
import { followFlow } from './follow-flow-system';
import type { ControlPanelSystem } from './control-panel-system';

export class KeyboardDebugSystem extends createSystem({}) {
  private panelSystem: ControlPanelSystem | null = null;
  private demoStarted = false;
  private demoTimer = 0;
  private baselineSkip = false;

  bindPanel(sys: ControlPanelSystem): void {
    this.panelSystem = sys;
  }

  init(): void {
    const params = new URLSearchParams(window.location.search);
    if (params.has('autodemo') || window.localStorage.getItem('mf.autodemo') === '1') {
      autoDemo.value = true;
      setScanAutoDemo(true);
      this.demoStarted = false;
      this.demoTimer = 0;
    }
    this.cleanupFuncs.push(
      scanBaselineReady.subscribe((ready) => {
        // autodemo：跳过基准锁定的相机检测
        if (ready && autoDemo.peek() && !this.baselineSkip) {
          this.baselineSkip = true;
          window.setTimeout(() => scanFlow?.debugSkipBaseline(), 400);
        }
      }),
    );
  }

  update(delta: number): void {
    if (autoDemo.peek() && !this.demoStarted) {
      this.demoTimer += delta;
      if (solverClient.isReady && this.demoTimer > 1) {
        this.demoStarted = true;
        void solverClient.scramble().then(({ cells }) => {
          scanFlow?.debugInject(cells);
        });
      }
      return;
    }

    const kb = this.world.input.keyboard;
    if (!kb) return;
    if (kb.getKeyDown('KeyE')) this.panelSystem?.debugToggle();
    if (kb.getKeyDown('ArrowRight')) followFlow?.next();
    if (kb.getKeyDown('ArrowLeft')) followFlow?.prev();
    if (kb.getKeyDown('KeyA')) {
      const st = followFlow?.getState();
      if (st) followFlow?.setMode(st.mode === 'auto' ? 'manual' : 'auto');
    }
    if (kb.getKeyDown('Digit1')) followFlow?.speedStep(-1); // 慢一点
    if (kb.getKeyDown('Digit2')) followFlow?.speedReset(); // 常速
    if (kb.getKeyDown('Digit3')) followFlow?.speedStep(1); // 快一点
    if (kb.getKeyDown('KeyR')) followFlow?.requestRescan();
    if (kb.getKeyDown('KeyC')) followFlow?.debugCelebrate();
    if (kb.getKeyDown('KeyS')) {
      void solverClient.scramble().then(({ cells }) => scanFlow?.debugInject(cells));
    }
  }
}
