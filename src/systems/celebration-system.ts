/**
 * CelebrationSystem — 完成庆祝（DESIGN §6.5）：彩纸喷发 + 魔方彩虹脉冲。
 * 粒子池预分配，帧内仅矩阵更新。
 */

import {
  Color,
  DoubleSide,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  Vector3,
  createSystem,
} from '@iwsdk/core';
import { flowPhase } from '../app/state';
import { cubeView } from './cube-system';
import { COLOR_HEX } from '../app/text-panel';

const COUNT = 140;
const LIFE = 3.2;
const GRAVITY = -0.55;

const originWorld = new Vector3();

interface Particle {
  pos: Vector3;
  vel: Vector3;
  rot: Quaternion;
  rotAxis: Vector3;
  rotSpeed: number;
  color: Color;
  life: number;
}

export class CelebrationSystem extends createSystem({}) {
  private mesh!: InstancedMesh;
  private particles: Particle[] = [];
  private active = false;
  private time = 0;
  private mat4 = new Matrix4();
  private scale = new Vector3(1, 1, 1);
  private spinQ = new Quaternion();
  private aliveIndices: number[] = [];

  init(): void {
    const geo = new PlaneGeometry(0.022, 0.03);
    const mat = new MeshBasicMaterial({
      side: DoubleSide,
      transparent: true,
      opacity: 1,
      toneMapped: false,
    });
    this.mesh = new InstancedMesh(geo, mat, COUNT);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.renderOrder = 20;
    for (let i = 0; i < COUNT; i++) {
      this.particles.push({
        pos: new Vector3(),
        vel: new Vector3(),
        rot: new Quaternion(),
        rotAxis: new Vector3(),
        rotSpeed: 0,
        color: new Color(),
        life: 0,
      });
    }
    this.world.createTransformEntity(this.mesh);
    this.cleanupFuncs.push(
      flowPhase.subscribe((phase) => {
        if (phase === 'celebrating') this.burst();
      }),
    );
  }

  private burst(): void {
    cubeView.root.getWorldPosition(originWorld);
    this.active = true;
    this.time = 0;
    const colors = Object.values(COLOR_HEX);
    for (let i = 0; i < COUNT; i++) {
      const p = this.particles[i];
      p.pos.set(originWorld.x, originWorld.y, originWorld.z);
      const theta = Math.random() * Math.PI * 2;
      const speed = 0.5 + Math.random() * 0.9;
      const upBias = 0.9 + Math.random() * 0.9;
      p.vel.set(
        Math.cos(theta) * speed * 0.55,
        upBias * speed,
        Math.sin(theta) * speed * 0.55 - 0.15,
      );
      p.rotAxis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      p.rotSpeed = 3 + Math.random() * 7;
      p.rot.setFromAxisAngle(p.rotAxis, Math.random() * Math.PI * 2);
      p.color.set(colors[i % colors.length]);
      p.life = LIFE * (0.75 + Math.random() * 0.5);
      this.mesh.setColorAt(i, p.color);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.mesh.count = COUNT;
  }

  update(delta: number): void {
    if (!this.active) return;
    this.time += delta;
    let alive = 0;
    this.aliveIndices.length = 0;
    for (let i = 0; i < COUNT; i++) {
      const p = this.particles[i];
      p.life -= delta;
      if (p.life <= 0) continue;
      p.vel.y += GRAVITY * delta;
      p.vel.multiplyScalar(1 - 0.35 * delta);
      p.pos.addScaledVector(p.vel, delta);
      this.spinQ.setFromAxisAngle(p.rotAxis, p.rotSpeed * delta);
      p.rot.multiply(this.spinQ);
      const fade = Math.min(1, p.life / 0.6);
      this.scale.setScalar(0.6 + fade * 0.6);
      this.mat4.compose(p.pos, p.rot, this.scale);
      this.mesh.setMatrixAt(alive, this.mat4);
      this.aliveIndices.push(i);
      alive++;
    }
    // 颜色按存活序重排（带透明度的整体淡出）
    for (let j = 0; j < alive; j++) {
      this.mesh.setColorAt(j, this.particles[this.aliveIndices[j]].color);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.mesh.count = alive;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (alive === 0 || this.time > LIFE + 1) {
      this.active = false;
      this.mesh.count = 0;
    }
  }
}
