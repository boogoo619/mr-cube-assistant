/**
 * 手部追踪采样 — WebXR 关节空间 → 世界坐标。
 * 全部写入调用方传入的 out 对象，帧内零分配。
 *
 * 关节名以 TS 的 XRHandJoint 类型做编译期校验（规范命名：
 * 拇指不带 "finger"（thumb-metacarpal），四指带（index-finger-metacarpal 等））。
 */

import { Vector3, type World } from '@iwsdk/core';

export interface HandSnapshot {
  tracked: boolean;
  wrist: Vector3;
  indexTip: Vector3;
  /** 中指掌指关节（手背中心近似） */
  middleMC: Vector3;
  indexMC: Vector3;
  pinkyMC: Vector3;
  /** 手背法向（远离掌心） */
  backNormal: Vector3;
}

export const makeHandSnapshot = (): HandSnapshot => ({
  tracked: false,
  wrist: new Vector3(),
  indexTip: new Vector3(),
  middleMC: new Vector3(),
  indexMC: new Vector3(),
  pinkyMC: new Vector3(),
  backNormal: new Vector3(0, 1, 0),
});

const tmpA = new Vector3();
const tmpB = new Vector3();

/**
 * 采样某只手的关节世界坐标。必须在 System.update() 内调用
 * （world.xrFrame 仅当帧有效）。任何异常都吞掉并标记未追踪 —
 * 本函数运行在每帧更新链上，绝不允许抛出。
 */
export function sampleHand(
  world: World,
  handedness: 'left' | 'right',
  out: HandSnapshot,
): HandSnapshot {
  out.tracked = false;
  try {
    const frame = world.xrFrame;
    const refSpace = world.xrReferenceSpace;
    if (!frame || !refSpace) return out;
    const source = world.input.xr.getPrimaryInputSource(handedness);
    const hand = source?.hand;
    if (!hand) return out;

    const joint = (name: XRHandJoint): XRJointPose | null => {
      const space = hand.get(name);
      if (!space) return null;
      return frame.getJointPose?.(space, refSpace) ?? null;
    };

    const read = (name: XRHandJoint, target: Vector3): boolean => {
      const pose = joint(name);
      if (!pose) return false;
      target.set(pose.transform.position.x, pose.transform.position.y, pose.transform.position.z);
      return true;
    };

    const okWrist = read('wrist', out.wrist);
    const okMiddle = read('middle-finger-metacarpal', out.middleMC);
    const okIndexTip = read('index-finger-tip', out.indexTip);
    const okIndexMC = read('index-finger-metacarpal', out.indexMC);
    const okPinkyMC = read('pinky-finger-metacarpal', out.pinkyMC);
    if (!okWrist || !okMiddle || !okIndexTip || !okIndexMC || !okPinkyMC) return out;

    // 手背法向：掌面叉积，方向取离拇指更远的一侧（手背侧）
    tmpA.subVectors(out.indexMC, out.wrist);
    tmpB.subVectors(out.pinkyMC, out.wrist);
    out.backNormal.crossVectors(tmpA, tmpB).normalize();
    const thumb = joint('thumb-metacarpal');
    if (thumb) {
      tmpA.set(thumb.transform.position.x, thumb.transform.position.y, thumb.transform.position.z);
      // 法向若指向拇指一侧则翻转（拇指在掌面边缘，点积为正说明法向朝掌心侧）
      if (tmpA.sub(out.middleMC).dot(out.backNormal) > 0) {
        out.backNormal.negate();
      }
    }
    out.tracked = true;
  } catch (e) {
    // 追踪数据异常帧：按未追踪处理，绝不打断渲染循环
    console.warn('[mf][hands] sample error', e);
    out.tracked = false;
  }
  return out;
}
