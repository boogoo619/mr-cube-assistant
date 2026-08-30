/**
 * DiagnosticsSystem — 头显内调试 HUD + 崩溃指示牌。
 *
 * 视野上方常驻一块多行调试面板（加大版，服务真机排障）：
 *   ① fps / 流程阶段 / 相机   ② 检测器摘要   ③ 扫描状态机 / 求解器
 *   ④ 最近一次六面校验的结论（粘性，含失败原因的中文解释）
 *   ⑤ 最近日志（环形缓冲末尾数条）
 * 页面未捕获异常显示在视野下方。平面页可直接看控制台。
 */

import { createSystem, Group } from '@iwsdk/core';
import { yawRoot } from '../app/layout';
import { TextPanel, type PanelLine } from '../app/text-panel';
import {
  clearHudDirty,
  debugLines,
  debugStats,
  isHudDirty,
} from '../app/debug';
import { flowPhase, hudVisible } from '../app/state';

const PHASE_TEXT: Record<string, string> = {
  idle: '未开始',
  scanning: '扫描',
  following: '跟随',
  celebrating: '庆祝',
};

const LOG_TAIL = 7;
const LOG_MAX_CHARS = 110;

export class DiagnosticsSystem extends createSystem({}) {
  private hud!: TextPanel;
  private errorPanel!: TextPanel;
  private errors: string[] = [];
  private fpsAccum = 0;
  private fpsFrames = 0;
  private hudTimer = 0;

  init(): void {
    this.hud = new TextPanel({
      widthPx: 1320,
      heightPx: 800,
      worldW: 0.62,
      worldH: 0.376,
      mainFontPx: 46,
      subFontPx: 40,
      radius: 28,
    });
    const hudHolder = new Group();
    // 挂 yawRoot 随整组被胶囊拖动/转向（坐标为组局部）：低于水平视线，
    // 低头可见、平时看前方水平空间不受影响。后仰约 50° 便于俯视阅读。
    hudHolder.position.set(0, 0.16, -0.45);
    hudHolder.rotation.x = -0.87;
    hudHolder.add(this.hud.group);
    // HUD 不参与抓取命中：只有胶囊手柄可抓，指向/低头看 HUD 不会误拖整组
    this.hud.group.pointerEventsType = { deny: 'grab' };
    yawRoot.add(hudHolder);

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
      // HUD 显示开关（校准面板）：隐藏期跳过重绘；重新显示时强制全量刷新
      hudVisible.subscribe((v) => {
        this.hud.setOpacity(v ? 1 : 0);
        if (v) this.hudTimer = 1;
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
    // HUD 被用户隐藏：不重绘不刷新（省 4Hz canvas 重绘与纹理上传），
    // 期间 isHudDirty 不清理，重新显示时自动全量补一帧
    if (!hudVisible.peek()) return;
    if (!isHudDirty() && debugStats.fps === 0) return;

    const s = debugStats;
    const validationColor = s.validation.startsWith('✅')
      ? '#8ce8a4'
      : s.validation.startsWith('❌')
        ? '#ffb46b'
        : 'rgba(235, 240, 248, 0.85)';
    const lines: PanelLine[] = [
      {
        text: `${s.fps}fps｜阶段:${PHASE_TEXT[s.phase] ?? s.phase}｜相机:${s.cam}`,
        color: '#9cd8ff',
      },
      { text: `检测:${s.det}`, color: '#dce6f4' },
      {
        text: `扫描:${s.scan}｜求解:${s.solver}${s.follow === '-' ? '' : `｜跟随:${s.follow}`}`,
        color: '#dce6f4',
        wrap: true,
      },
      { text: `校验:${s.validation}`, color: validationColor, wrap: true },
      { text: '── 最近日志 ──', color: 'rgba(255,255,255,0.45)' },
      ...debugLines.slice(-LOG_TAIL).map(
        (l): PanelLine => ({
          text: l.length > LOG_MAX_CHARS ? `${l.slice(0, LOG_MAX_CHARS)}…` : l,
          color: '#eef2f9',
        }),
      ),
    ];
    this.hud.setLines(lines);
    clearHudDirty();
  }
}
