/**
 * 布局锚定 — 所有常驻内容（魔方/提示/倒数/取景器）挂在共享 layoutRoot 下，
 * 坐标为"布局局部坐标"（原点=脚下、-Z=用户前方、胸口高度 1.4m 附近）。
 *
 * 进入 MR 会话时按头显当前朝向重新锚定：内容永远出现在用户正前方，
 * 不依赖 AR 参考空间的原点朝向（Quest 的 local-floor 初始 yaw 不可控）。
 *
 * 层级分三层：layoutRoot 只承担会话锚定（进 MR 摆到正前方）；
 * dragRoot 承担用户手动拖拽偏移（捏住胶囊手柄移动，GrabSystem 独占写入）；
 * yawRoot 承担整组朝向（拖动中绕捏点转向头显，CubeSystem 独占写入）。
 */

import { Group, Vector3, type World } from '@iwsdk/core';

export const layoutRoot = new Group();

/** 用户拖拽层：只被 GrabSystem 的 handle 写 position */
export const dragRoot = new Group();
dragRoot.name = 'DragRoot';

/** 朝向层：整组绕捏点（胶囊）转向头显，与拖拽层互不覆盖 */
export const yawRoot = new Group();
yawRoot.name = 'YawRoot';

const headPos = new Vector3();
const headDir = new Vector3();

let lastAnchoredInXR = false;
let anchoredAt = -1e9;

/** 把布局锚定到头显当前朝向的正前方（仅在进入沉浸会话时调用） */
export function anchorLayoutToHead(world: World): void {
  const head = world.player.head;
  head.getWorldPosition(headPos);
  head.getWorldDirection(headDir);
  // 水平化
  headDir.y = 0;
  if (headDir.lengthSq() < 1e-6) headDir.set(0, 0, -1);
  headDir.normalize();
  // 布局局部 -Z 指向视线方向：Ry(θ)·(0,0,-1) = (−sinθ, −cosθ) = (fx, fz)
  const yaw = Math.atan2(-headDir.x, -headDir.z);
  layoutRoot.position.set(headPos.x, 0, headPos.z);
  layoutRoot.rotation.set(0, yaw, 0);
  anchoredAt = performance.now() / 1000;
}

/** 会话可见性变化时调用；返回是否发生了"进入沉浸"的边沿 */
export function handleVisibilityForAnchoring(world: World): boolean {
  const visible = world.visibilityState.peek();
  const immersive = visible !== 'non-immersive' && visible !== 'hidden';
  if (immersive && !lastAnchoredInXR) {
    lastAnchoredInXR = true;
    anchorLayoutToHead(world);
    return true;
  }
  if (!immersive) {
    lastAnchoredInXR = false;
    return false;
  }
  // 进入后 3 秒内纠偏：若用户视线与布局朝向偏差过大（锚定瞬间姿态未稳），重新锚定
  const now = performance.now() / 1000;
  if (now - anchoredAt < 3) {
    const head = world.player.head;
    head.getWorldDirection(headDir);
    headDir.y = 0;
    if (headDir.lengthSq() > 1e-6) {
      headDir.normalize();
      const fx = -Math.sin(layoutRoot.rotation.y);
      const fz = -Math.cos(layoutRoot.rotation.y);
      const dot = headDir.x * fx + headDir.z * fz;
      if (dot < Math.cos((60 * Math.PI) / 180)) {
        anchorLayoutToHead(world);
      }
    }
  }
  return false;
}
