/**
 * 四元数"吸附到 24 旋转群"的符号健壮性审计（对应 cube-view.ts finishTurn）。
 *
 * 背景：finishTurn 用 q.dot(cubie.quaternion) 找最近 24 朝向。四元数 q 与 -q
 * 表示同一朝向，但 q.dot(-q) = -1，导致符号为负的 cubie 被吸附到错误朝向，
 * 贴纸法线朝内 → 被 FrontSide 背面剔除 → "色块消失、只剩黑盒"。
 * 本脚本验证：改取 |dot| 后能稳定恢复正确朝向，且不破坏正常（无符号翻转）情形。
 */

import { Matrix4, Quaternion, Vector3 } from 'three';
import { rotationMatrix } from '../src/lib/cube/model.ts';

const ROTATION_COUNT = 24;

const quatOfRotation = (r: number): Quaternion => {
  const m = rotationMatrix(r);
  const m4 = new Matrix4().set(
    m[0][0], m[0][1], m[0][2], 0,
    m[1][0], m[1][1], m[1][2], 0,
    m[2][0], m[2][1], m[2][2], 0,
    0, 0, 0, 1,
  );
  return new Quaternion().setFromRotationMatrix(m4);
};

const SNAP_QUATS: Quaternion[] = Array.from({ length: ROTATION_COUNT }, (_, i) =>
  quatOfRotation(i),
);

/** 旧逻辑（有符号点积） */
const snapOld = (v: Quaternion): number => {
  let bestIdx = 0;
  let bestDot = -2;
  for (let i = 0; i < ROTATION_COUNT; i++) {
    const d = SNAP_QUATS[i].dot(v);
    if (d > bestDot) {
      bestDot = d;
      bestIdx = i;
    }
  }
  return bestIdx;
};

/** 新逻辑（取绝对值） */
const snapNew = (v: Quaternion): number => {
  let bestIdx = 0;
  let bestDot = -1;
  for (let i = 0; i < ROTATION_COUNT; i++) {
    const d = Math.abs(SNAP_QUATS[i].dot(v));
    if (d > bestDot) {
      bestDot = d;
      bestIdx = i;
    }
  }
  return bestIdx;
};

let oldFails = 0;
let newFails = 0;
let oldDetail = 0;

console.log('A) ±q 全量符号测试（24 朝向 × 2 符号 = 48 例）:');
for (let i = 0; i < ROTATION_COUNT; i++) {
  const q = SNAP_QUATS[i];
  for (const sign of [1, -1]) {
    const v = q.clone();
    if (sign === -1) {
      v.x = -v.x;
      v.y = -v.y;
      v.z = -v.z;
      v.w = -v.w;
    } // v = ±q，同一朝向
    const oldIdx = snapOld(v);
    const newIdx = snapNew(v);
    if (oldIdx !== i) {
      oldFails++;
      if (oldDetail < 8) {
        console.log(`  旧逻辑误判：真值=${i} 输入符号=${sign} 吸附到=${oldIdx}`);
        oldDetail++;
      }
    }
    if (newIdx !== i) newFails++;
  }
}
console.log(`  旧逻辑（raw dot）误判 ${oldFails}/48`);
console.log(`  新逻辑（|dot|） 误判 ${newFails}/48`);

// B) 无符号翻转的微小浮点扰动：确认取绝对值不会破坏正常吸附
let pertOldFails = 0;
let pertNewFails = 0;
console.log('\nB) 微小扰动（无符号翻转）回归（24 × 200 = 4800 例）:');
let seed = 20260830;
const rng = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
for (let i = 0; i < ROTATION_COUNT; i++) {
  for (let k = 0; k < 200; k++) {
    // 给真值叠加一个 <10° 的随机扰动四元数，模拟浮点漂移
    const axis = new Quaternion().setFromAxisAngle(
      new Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize(),
      (rng() - 0.5) * 0.3,
    );
    const v = SNAP_QUATS[i].clone().multiply(axis).normalize();
    if (snapOld(v) !== i) pertOldFails++;
    if (snapNew(v) !== i) pertNewFails++;
  }
}
console.log(`  旧逻辑扰动误判 ${pertOldFails}/4800`);
console.log(`  新逻辑扰动误判 ${pertNewFails}/4800`);

const fail = oldFails > 0 || newFails > 0 || pertNewFails > 0;
process.exit(fail ? 1 : 0);
