/**
 * 完成庆祝的"跳舞"驱动器 —— 魔方保持还原好的六面纯色，整体做节拍舞动。
 *
 * 只写三个无其它写入者的属性（见 cube-view.ts 层级注释）：
 *   root.rotation —— 匀速展示自转（6s/圈逐一展示纯色面）+ 跟拍扭摆；
 *   tilt.position —— 节拍蹦跳（重拍高/轻拍低）+ 横向碎步；
 *   body.scale    —— 落地压扁 / 空中伸展（绕 Y 压缩恒对齐重力方向）。
 * 不触碰任何 quaternion（呈现朝向/步骤倾斜保持恒定），
 * 不写 root.position/scale（归 PlacementTweener 独占）。
 * 纯数学驱动，update 零分配，循环自然连续。
 */

import { type Group } from '@iwsdk/core';

/** 一拍时长（秒），120 BPM —— 彩纸波次也对齐此节拍 */
export const DANCE_BEAT = 0.5;

const HOP_HIGH = 0.05; // 重拍跳高（米）
const HOP_LOW = 0.022; // 轻拍跳高（米）
const SHIMMY = 0.014; // 横向碎步幅度（米）
const SQUASH = 0.12; // 压扁/伸展系数
const TWIST = 0.34; // 跟拍扭摆幅度（rad，约 ±19°）
const SPIN_PERIOD = 6; // 展示自转一圈（秒）
const RAMP = 0.25; // 起舞渐入（半拍）：从静止平滑进入节拍，避免首帧突跳压扁

export class CubeDance {
  private t = -1;

  constructor(
    private root: Group,
    private tilt: Group,
    private body: Group,
  ) {}

  get active(): boolean {
    return this.t >= 0;
  }

  start(): void {
    this.t = 0;
  }

  /** 立即归零。不走补间：重扫路径 stopCelebrate 后同 tick 即 hardReset.cancelAll */
  stop(): void {
    this.t = -1;
    this.root.rotation.set(0, 0, 0);
    this.tilt.position.set(0, 0, 0);
    this.body.scale.set(1, 1, 1);
  }

  update(dt: number): void {
    if (this.t < 0) return;
    this.t += dt;
    const t = this.t;
    const beat = Math.floor(t / DANCE_BEAT);
    const u = (t / DANCE_BEAT) % 1;
    const arc = Math.sin(Math.PI * u); // 一拍一条弧，触地/起跳速度趋零
    const hop = arc * arc; // sin² 近似抛物线弹道
    const strong = beat % 2 === 0; // 强弱拍交替出律动
    const r = t >= RAMP ? 1 : t / RAMP;
    const ramp = r * r * (3 - 2 * r); // smoothstep 幅度渐入
    this.tilt.position.set(
      SHIMMY * (strong ? 1 : -1) * arc * ramp, // 偶拍向左、奇拍向右的踏步感
      (strong ? HOP_HIGH : HOP_LOW) * hop * ramp,
      0,
    );
    const sy = 1 - SQUASH * ramp * Math.cos(2 * Math.PI * u); // 触地压扁、顶点伸展
    const sxz = 1 / Math.sqrt(sy); // 反向补偿，近似保体积
    this.body.scale.set(sxz, sy, sxz);
    this.root.rotation.y = (2 * Math.PI * t) / SPIN_PERIOD + TWIST * ramp * Math.sin(Math.PI * t / DANCE_BEAT);
  }
}
