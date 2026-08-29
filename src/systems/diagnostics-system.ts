/**
 * DiagnosticsSystem — 头显内调试 HUD + 崩溃指示牌。
 *
 * 视野上方常驻一条紧凑状态栏：FPS / 流程阶段 / 扫描状态机 / 相机 /
 * 检测 / 求解器 / 最近事件（2 行）。页面未捕获异常显示在视野下方。
 * 平面页可直接看控制台，HUD 主要服务真机调试。
 */

import { createSystem, Group } from '@iwsdk/core';
import { TextPanel } from '../app/text-panel';
import {
  clearHudDirty,
  debugLines,
  debugStats,
  isHudDirty,
} from '../app/debug';
import { flowPhase } from '../app/state';

export class DiagnosticsSystem extends createSystem({}) {
  private hud!: TextPanel;
  private errorPanel!: TextPanel;
  private errors: string[] = [];
  private fpsAccum = 0;
  private fpsFrames = 0;
  private hudTimer = 0;

  init(): void {
    this.hud = new TextPanel({
      widthPx: 1100,
      heightPx: 150,
      worldW: 0.5,
      worldH: 0.068,
      mainFontPx: 34,
      subFontPx: 30,
      radius: 22,
    });
    const hudHolder = new Group();
    hudHolder.position.set(0, 0.16, -0.42);
    hudHolder.add(this.hud.group);
    this.world.player.head.add(hudHolder);

    this.errorPanel = new TextPanel({
      widthPx: 900,
      heightPx: 150,
      worldW: 0.4,
      worldH: 0.066,
      mainFontPx: 36,
      radius: 24,
    });
    this.errorPanel.setText('');
    this.errorPanel.setOpacity(0);
    const errHolder = new Group();
    errHolder.position.set(0, -0.16, -0.42);
    errHolder.add(this.errorPanel.group);
    this.world.player.head.add(errHolder);

    this.cleanupFuncs.push(
      flowPhase.subscribe((p) => {
        debugStats.phase = p;
      }),
    );

    window.addEventListener('error', (e) => {
      this.pushError(e.message || String(e.error ?? 'unknown'));
    });
    window.addEventListener('unhandledrejection', (e) => {
      this.pushError(`promise: ${String((e as PromiseRejectionEvent).reason).slice(0, 90)}`);
    });
  }

  private pushError(msg: string): void {
    this.errors.push(msg.slice(0, 110));
    if (this.errors.length > 2) this.errors.shift();
    this.errorPanel.setText(`⚠ ${this.errors.join(' / ')}`);
    this.errorPanel.setOpacity(1);
    console.error('[mf][error]', msg);
  }

  update(delta: number): void {
    // FPS 统计（1 秒窗口）
    this.fpsAccum += delta;
    this.fpsFrames++;
    if (this.fpsAccum >= 1) {
      debugStats.fps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
      this.hudTimer = 1; // 强制刷新
    }

    this.hudTimer += delta;
    if (this.hudTimer < 0.25) return;
    this.hudTimer = 0;
    if (!isHudDirty() && debugStats.fps === 0) return;

    const s = debugStats;
    const recent = debugLines.slice(-2).join('  ');
    this.hud.setText(
      `${s.fps}fps · ${s.phase} · ${s.scan} · 相机:${s.cam}`,
      `${s.det} · ${s.solver}${recent ? ` · ${recent}` : ''}`,
    );
    clearHudDirty();
  }
}
