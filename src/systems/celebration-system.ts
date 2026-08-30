/**
 * CelebrationSystem — 完成庆祝（DESIGN §6.5）：多波次彩纸喷发。
 * 开场三连发踩舞蹈节拍，之后每 8 拍一波、喷泉/环形冠爆交替；
 * 整体舞蹈由 CubeDance 驱动（cube-view 内），本系统只管彩纸。
 * 粒子池预分配，波次调度全用标量状态，帧内零分配。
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
import { CUBE_EXTENT } from '../app/cube-view';
import { DANCE_BEAT } from '../app/cube-dance';
import { COLOR_HEX } from '../app/text-panel';
import { Sfx } from '../app/sounds';

const COUNT = 240;
const LIFE = 3.2;
const GRAVITY = -0.55;
const WAVE_SIZE = 80;
/** 开场三连发时刻（秒）：0 / 1 拍 / 2 拍，之后每 8 拍循环一波 */
const OPENING_TIMES = [0, DANCE_BEAT, DANCE_BEAT * 2];
const LOOP_INTERVAL = DANCE_BEAT * 8;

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
  private colors: Color[] = [];
  /** 有在飞粒子或待发波次（update 需要跑） */
  private active = false;
  /** flowPhase === 'celebrating' 期间为真（波次调度开） */
  private scheduled = false;
  private clock = 0;
  private nextWaveAt = 0;
  private openingIdx = 0;
  private waveIdx = 0;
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
    this.colors = Object.values(COLOR_HEX).map((hex) => new Color(hex));
    this.world.createTransformEntity(this.mesh);
    this.cleanupFuncs.push(
      flowPhase.subscribe((phase) => {
        if (phase === 'celebrating') {
          this.scheduled = true;
          this.active = true;
          this.clock = 0;
          this.openingIdx = 0;
          this.waveIdx = 0;
          this.nextWaveAt = OPENING_TIMES[0];
        } else {
          // 不杀在飞粒子：让它们自然落完，重扫转场更柔和
          this.scheduled = false;
        }
      }),
    );
  }

  /** 认领死亡槽位喷一波：0=喷泉（顶面上抛）1=环形冠爆（水平绽开）；池满自然截断 */
  private spawnWave(style: 0 | 1, count: number): void {
    cubeView.root.getWorldPosition(originWorld);
    let spawned = 0;
    for (let i = 0; i < COUNT && spawned < count; i++) {
      const p = this.particles[i];
      if (p.life > 0) continue;
      p.pos.copy(originWorld);
      if (style === 0) {
        p.pos.y += CUBE_EXTENT; // 从顶面喷出，更像礼花
        const theta = Math.random() * Math.PI * 2;
        const speed = 0.5 + Math.random() * 0.9;
        const upBias = 0.9 + Math.random() * 0.9;
        p.vel.set(
          Math.cos(theta) * speed * 0.55,
          upBias * speed,
          Math.sin(theta) * speed * 0.55 - 0.15,
        );
      } else {
        // 均匀方位角 + 恒定水平速度 + 微向上倾，向外绽开的皇冠
        const a = (spawned / count) * Math.PI * 2 + Math.random() * 0.25;
        const s = 0.9 + Math.random() * 0.25;
        p.vel.set(Math.cos(a) * s, 0.35 + Math.random() * 0.3, Math.sin(a) * s);
      }
      p.rotAxis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      p.rotSpeed = 3 + Math.random() * 7;
      p.rot.setFromAxisAngle(p.rotAxis, Math.random() * Math.PI * 2);
      p.color.copy(this.colors[(i + this.waveIdx) % this.colors.length]);
      p.life = LIFE * (0.75 + Math.random() * 0.5);
      spawned++;
    }
  }

  update(delta: number): void {
    if (this.scheduled) {
      this.clock += delta;
      if (this.clock >= this.nextWaveAt) {
        this.spawnWave(this.waveIdx % 2 === 1 ? 1 : 0, WAVE_SIZE);
        Sfx.play('pop', 0.5); // 音画同拍
        this.waveIdx++;
        this.openingIdx++;
        this.nextWaveAt =
          this.openingIdx < OPENING_TIMES.length ? OPENING_TIMES[this.openingIdx] : this.clock + LOOP_INTERVAL;
      }
    }
    if (!this.active) return;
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
    if (alive === 0 && !this.scheduled) {
      this.active = false;
      this.mesh.count = 0;
    }
  }
}
