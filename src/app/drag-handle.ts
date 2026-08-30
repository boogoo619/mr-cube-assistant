/**
 * 拖拽手柄 — 悬浮在提示面板下方的横置胶囊条，是整组内容（魔方 + 面板）
 * 的移动抓手：手柄所在实体挂 OneHandGrabbable，捏住胶囊即可拖走整组。
 */

import { CapsuleGeometry, Mesh, MeshStandardMaterial } from '@iwsdk/core';

const IDLE_COLOR = 0xd6dce8;
const IDLE_EMISSIVE = 0x6f7a8c;
const GRABBED_EMISSIVE = 0x9fdcff;

export class DragHandle {
  readonly mesh: Mesh;
  /** 不可见加粗命中代理：grab 指针碰撞球心在掌心，捏合时掌心距细胶囊可达
   * 8-10cm（手里握着真魔方时更远），细胶囊会脱靶；放大命中区而不放大视觉 */
  readonly hitMesh: Mesh;
  private material: MeshStandardMaterial;
  private grabbed = false;

  constructor(radius = 0.0112, length = 0.128) {
    this.material = new MeshStandardMaterial({
      color: IDLE_COLOR,
      roughness: 0.45,
      metalness: 0.05,
      emissive: IDLE_EMISSIVE,
      emissiveIntensity: 0.25,
    });
    // CapsuleGeometry 长轴为 Y，旋转让胶囊横置成 X 向把手
    this.mesh = new Mesh(
      new CapsuleGeometry(radius, length, 6, 24),
      this.material,
    );
    this.mesh.rotation.z = Math.PI / 2;
    this.mesh.name = 'DragHandle';
    this.hitMesh = new Mesh(
      new CapsuleGeometry(radius + 0.04, length + 0.06, 4, 12),
    );
    this.hitMesh.visible = false;
    this.hitMesh.name = 'DragHandleHit';
    this.mesh.add(this.hitMesh);
  }

  /** 抓取态视觉反馈（Grabbed 标签由 GrabSystem 维护，此处只读驱动材质） */
  setGrabbed(v: boolean): void {
    if (v === this.grabbed) return;
    this.grabbed = v;
    if (v) {
      this.material.color.set(0xffffff);
      this.material.emissive.set(GRABBED_EMISSIVE);
      this.material.emissiveIntensity = 0.85;
    } else {
      this.material.color.set(IDLE_COLOR);
      this.material.emissive.set(IDLE_EMISSIVE);
      this.material.emissiveIntensity = 0.25;
    }
  }
}
