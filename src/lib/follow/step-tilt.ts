/**
 * 跟练步骤演示的整体倾斜映射（纯函数，无 three 依赖，可离线测）。
 */
import type { Move } from '../cube/model';

/** 倾斜幅度（弧度）：20° */
export const STEP_TILT_RAD = Math.PI / 9;

/** 倾斜补间时长（秒）；4× 倍速步进间隔 1s 也必然完成 */
export const STEP_TILT_DURATION = 0.4;

/** 呈现系欧拉角：x=俯仰（正=前倾向用户），y=偏航（负=向左转） */
export interface StepTilt {
  x: number;
  y: number;
}

/**
 * 步骤面 → 整体倾斜角。倾斜层在 body 之外（呈现系），步骤面法向恒等于
 * FACE_FRAME[face].n（body 的 rg 与选层的 inv(rg) 抵消），与 rg 无关——
 * 前提：跟随阶段 body 姿态恒为 quatOfRotation(rg)（turnLayer 只动 pivot）。
 * F/B 与清除态(null)归零；B 不转是产品明确要求（背面可见性由放大箭头兜底）。
 */
export const stepTiltOf = (move: Move | null): StepTilt => {
  switch (move?.face) {
    case 'R':
      return { x: 0, y: -STEP_TILT_RAD }; // Ry(-θ)·(1,0,0) 的 z 分量为正：右面法向转向用户
    case 'L':
      return { x: 0, y: STEP_TILT_RAD }; // 对称
    case 'U':
      return { x: STEP_TILT_RAD, y: 0 }; // Rx(+θ)·(0,1,0) 的 z 分量为正：顶面前倾
    case 'D':
      return { x: -STEP_TILT_RAD, y: 0 }; // 底面朝用户：后仰
    default:
      return { x: 0, y: 0 }; // F / B / null
  }
};
