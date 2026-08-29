/**
 * 平面页相机门 — 在进入 XR 之前的普通页面态完成相机权限申请与外侧相机选择
 * （DESIGN §3：进入头显后再弹权限体验极差），并提供手动换相机兜底。
 */

import { CameraUtils, type World } from '@iwsdk/core';
import { setViewfinderDevice, startViewfinderCamera } from './systems/viewfinder-system';
import { debugLog } from './app/debug';

export class FlatGate {
  private root: HTMLDivElement;
  private statusEl: HTMLHeadingElement;
  private startBtn: HTMLButtonElement;
  private enterBtn: HTMLButtonElement;
  private swapBtn: HTMLButtonElement;
  private devices: { deviceId: string; label: string }[] = [];
  private picked = -1;

  private enterClick: () => void = () => this.enterXR();

  constructor(private world: World) {
    this.root = document.getElementById('gate') as HTMLDivElement;
    this.statusEl = document.getElementById('gate-status') as HTMLHeadingElement;
    this.startBtn = document.getElementById('gate-start') as HTMLButtonElement;
    this.enterBtn = document.getElementById('gate-enter') as HTMLButtonElement;
    this.swapBtn = document.getElementById('gate-swap') as HTMLButtonElement;
    this.startBtn.addEventListener('click', () => void this.requestPermission());
    this.swapBtn.addEventListener('click', () => this.cycleDevice());
    this.enterBtn.addEventListener('click', () => this.enterClick());
    // XR 会话启动（或任何进入沉浸态）即隐藏门帘
    this.world.visibilityState.subscribe((state) => {
      if (state !== 'non-immersive' && state !== 'hidden') this.dismiss();
    });
  }

  private setStatus(text: string): void {
    this.statusEl.textContent = text;
  }

  private async requestPermission(): Promise<void> {
    this.startBtn.disabled = true;
    this.setStatus('正在请求相机权限…');
    try {
      const devices = await CameraUtils.getDevices(true);
      this.devices = devices.map((d) => ({ deviceId: d.deviceId, label: d.label }));
      debugLog('cam', `枚举到 ${this.devices.length} 个相机: ${this.devices.map((d, i) => `${i}=${d.label || '未命名'}`).join(' | ')}`);
      if (this.devices.length === 0) {
        this.setStatus('没有检测到相机，请检查设备');
        this.startBtn.disabled = false;
        return;
      }
      this.pickOutward();
      debugLog('cam', `自动选择 #${this.picked}（${this.devices[this.picked].label || '未命名'}）`);
      this.setStatus(this.describePicked());
      startViewfinderCamera(this.devices[this.picked].deviceId);
      this.swapBtn.style.display = this.devices.length > 1 ? 'inline-block' : 'none';
      this.enterBtn.style.display = 'inline-block';
    } catch {
      this.setStatus('相机权限被拒绝：请允许后重试');
      this.startBtn.disabled = false;
      this.startBtn.textContent = '重试相机权限';
    }
  }

  /** 自动探测外侧相机：优先环境/后置语义，排除前置/自拍 */
  private pickOutward(): void {
    const outward = this.devices.findIndex((d) =>
      /outward|environment|external|rear|back|passthrough|world/i.test(d.label),
    );
    if (outward >= 0) {
      this.picked = outward;
      return;
    }
    const nonFront = this.devices.findIndex((d) => !/front|user|face|selfie/i.test(d.label));
    this.picked = nonFront >= 0 ? nonFront : this.devices.length - 1;
  }

  private describePicked(): string {
    const d = this.devices[this.picked];
    return `已选择相机：${d.label || '外置相机'}（${this.picked + 1}/${this.devices.length}）`;
  }

  private cycleDevice(): void {
    this.picked = (this.picked + 1) % this.devices.length;
    setViewfinderDevice(this.devices[this.picked].deviceId);
    this.setStatus(this.describePicked());
  }

  private enterXR(): void {
    this.setStatus('正在进入 MR…');
    try {
      this.world.launchXR();
    } catch (e) {
      console.warn('launchXR failed', e);
    }
    // 兜底：XR 不可用时退回浏览器预览模式
    window.setTimeout(() => {
      if (!this.world.session && this.root.style.display !== 'none') {
        this.setStatus('当前浏览器不支持 MR，已切换为预览模式');
        this.enterBtn.textContent = '以预览模式继续';
        this.enterClick = () => this.dismiss();
      }
    }, 2500);
  }

  dismiss(): void {
    this.root.style.display = 'none';
  }
}
