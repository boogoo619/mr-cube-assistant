/**
 * CubeSystem — 虚拟魔方实体与文字面板卫星（提示/倒数）的宿主。
 * 魔方本体与面板位置为运行时驱动，故由代码创建（createTransformEntity），
 * 场景 JSON 仅保留静态光照。
 */

import {
  Grabbed,
  OneHandGrabbable,
  createSystem,
  Quaternion,
  Vector3,
} from '@iwsdk/core';
import { VirtualCubeView } from '../app/cube-view';
import { TextPanel } from '../app/text-panel';
import { DragHandle } from '../app/drag-handle';
import { Ease, TweenManager } from '../app/tween';
import { VirtualCubeTag } from '../app/tags';
import { hudVisible } from '../app/state';
import { dragRoot, handleVisibilityForAnchoring, layoutRoot, yawRoot } from '../app/layout';

/** 魔方与卫星面板的档位预设（布局局部坐标：原点=脚下，-Z=用户前方） */
export const PLACEMENTS = {
  scan: { pos: [-0.3, 1.42, -0.54], scale: 0.85, hint: [-0.3, 1.24, -0.5] },
  baseline: { pos: [0, 1.44, -0.52], scale: 1.0, hint: [0, 1.24, -0.48] },
  work: { pos: [0, 1.5, -0.5], scale: 1.0, hint: [0, 1.31, -0.46] },
} as const;

export type PlacementName = keyof typeof PLACEMENTS;

/** HUD 显示时魔方+UI 的水平左移量：给居中铺在地面的 HUD 让出俯视视线 */
const HUD_POS_SHIFT = -0.4;
/** 扫描位的水平坐标：HUD 隐藏时 baseline/work 保持此位，不做"右移居中" */
const SCAN_POS_X = PLACEMENTS.scan.pos[0];

class PlacementTweener {
  private tween = new TweenManager();
  current: PlacementName = 'scan';
  constructor(
    private cube: VirtualCubeView,
    private hint: TextPanel,
  ) {}

  set(name: PlacementName, animated = true): Promise<void> {
    this.current = name;
    const p = PLACEMENTS[name];
    // scan 档保持取景器标定布局；HUD 显示 → baseline/work 左移让位地面 HUD；
    // HUD 隐藏 → 保持扫描位不动，不做"右移居中"
    const dx = name === 'scan'
      ? 0
      : hudVisible.peek()
        ? HUD_POS_SHIFT
        : SCAN_POS_X - p.pos[0];
    const pos = [p.pos[0] + dx, p.pos[1], p.pos[2]] as const;
    const hint = [p.hint[0] + dx, p.hint[1], p.hint[2]] as const;
    return new Promise((resolve) => {
      // 重入（档位切换途中 HUD 开关翻转）时作废旧补间，从当前值续走
      this.tween.cancelAll();
      if (!animated) {
        this.cube.root.position.set(pos[0], pos[1], pos[2]);
        this.cube.root.scale.setScalar(p.scale);
        this.hint.group.position.set(hint[0], hint[1], hint[2]);
        resolve();
        return;
      }
      const fromP = this.cube.root.position.clone();
      const fromS = this.cube.root.scale.x;
      const fromH = this.hint.group.position.clone();
      this.tween.add({
        duration: 0.9,
        ease: Ease.inOutQuad,
        onUpdate: (t) => {
          this.cube.root.position.set(
            fromP.x + (pos[0] - fromP.x) * t,
            fromP.y + (pos[1] - fromP.y) * t,
            fromP.z + (pos[2] - fromP.z) * t,
          );
          const s = fromS + (p.scale - fromS) * t;
          this.cube.root.scale.setScalar(s);
          this.hint.group.position.set(
            fromH.x + (hint[0] - fromH.x) * t,
            fromH.y + (hint[1] - fromH.y) * t,
            fromH.z + (hint[2] - fromH.z) * t,
          );
        },
        onComplete: resolve,
      });
    });
  }

  update(dt: number): void {
    this.tween.update(dt);
  }
}

export let cubeView: VirtualCubeView;
export let hintPanel: TextPanel;
export let countdownPanel: TextPanel;
export let placements: PlacementTweener;

export class CubeSystem extends createSystem({
  cube: { required: [VirtualCubeTag] },
  dragGrabbed: { required: [Grabbed] },
}) {
  private handle = new DragHandle();
  private grabbed = false;
  private pivotWorldPos = new Vector3();
  private headWorldPos = new Vector3();
  private faceDir = new Vector3();
  private layoutQuat = new Quaternion();
  private rotBefore = new Vector3();
  private rotAfter = new Vector3();
  private readonly upAxis = new Vector3(0, 1, 0);

  init(): void {
    cubeView = new VirtualCubeView();
    hintPanel = new TextPanel({
      widthPx: 1200,
      heightPx: 200,
      worldW: 0.66,
      worldH: 0.11,
      mainFontPx: 74,
      subFontPx: 40,
      radius: 40,
    });
    countdownPanel = new TextPanel({
      widthPx: 256,
      heightPx: 256,
      worldW: 0.16,
      worldH: 0.16,
      mainFontPx: 150,
      radius: 44,
    });
    countdownPanel.setText('');
    countdownPanel.setOpacity(0);

    const cubeEntity = this.world.createTransformEntity(cubeView.root);
    cubeEntity.addComponent(VirtualCubeTag);
    this.world.createTransformEntity(hintPanel.group);
    this.world.createTransformEntity(countdownPanel.group);
    // 常驻内容统一挂在 layoutRoot 下：进入 MR 时按头显朝向整体锚定到正前方。
    // 魔方与卫星面板再挂 dragRoot：捏住胶囊手柄可整组拖到想要的位置
    this.world.createTransformEntity(layoutRoot);
    const dragEntity = this.world.createTransformEntity(dragRoot);
    this.world.createTransformEntity(yawRoot);
    layoutRoot.add(dragRoot);
    dragRoot.add(yawRoot);
    // 内容挂朝向层：拖动位移（dragRoot）与整组转向（yawRoot）互不覆盖
    yawRoot.add(cubeView.root);
    yawRoot.add(hintPanel.group);
    yawRoot.add(countdownPanel.group);
    yawRoot.add(this.handle.mesh);
    dragEntity.addComponent(OneHandGrabbable, { rotate: false, translate: true });
    // 魔方/面板不参与抓取命中：转动真实魔方或点按面板时不会误拖整组
    cubeView.root.pointerEventsType = { deny: 'grab' };
    hintPanel.group.pointerEventsType = { deny: 'grab' };
    countdownPanel.group.pointerEventsType = { deny: 'grab' };
    // 抓取态高亮：订阅 Grabbed 边沿（标签由 GrabSystem 维护，此处只读）
    this.cleanupFuncs.push(
      this.queries.dragGrabbed.subscribe('qualify', () => {
        this.grabbed = true;
        this.handle.setGrabbed(true);
      }),
      this.queries.dragGrabbed.subscribe('disqualify', () => {
        this.grabbed = false;
        this.handle.setGrabbed(false);
        // 松手时直接对准，保住最终朝向
        this.faceHead(0, true);
      }),
    );

    placements = new PlacementTweener(cubeView, hintPanel);
    placements.set('scan', false);
    hintPanel.setText('');
    cubeView.setAllGray();
    // HUD 开关翻转时按当前档位重排（隐藏 → 居中，显示 → 左移让位）
    this.cleanupFuncs.push(
      hudVisible.subscribe(() => placements.set(placements.current, true)),
    );
  }

  update(delta: number): void {
    // 进入沉浸会话（或重进）时把内容锚定到用户当前视线正前方
    handleVisibilityForAnchoring(this.world);
    cubeView.update(delta);
    placements.update(delta);
    // 倒数面板跟随魔方上方（+0.30 避让顶面的大号步骤箭头，180° 远环顶约 +0.279）
    countdownPanel.group.position.set(
      cubeView.root.position.x,
      cubeView.root.position.y + 0.3,
      cubeView.root.position.z + 0.02,
    );
    // 胶囊手柄跟随提示面板下方：面板在档位间补间时手柄保持贴附
    const hint = hintPanel.group.position;
    this.handle.mesh.position.set(hint.x, hint.y - 0.09, hint.z + 0.025);
    // 拖动中整组实时绕捏点转向头显
    if (this.grabbed) this.faceHead(delta);
  }

  /**
   * 整组绕捏点（胶囊）的竖直轴转向头显，仅 yaw、不动俯仰/滚转。
   *
   * 必须绕捏点而非组原点旋转：原点在脚下，绕它转会把捏住的胶囊甩离手指，
   * 与 handle 的"捏点跟手"平移形成反馈回路（表现为频闪、不跟手）。
   * 这里在改 yaw 的同时补偿 yawRoot.position，使捏点世界位置保持不动。
   */
  private faceHead(delta: number, snap = false): void {
    this.handle.mesh.getWorldPosition(this.pivotWorldPos);
    this.player.head.getWorldPosition(this.headWorldPos);
    this.faceDir.subVectors(this.headWorldPos, this.pivotWorldPos);
    this.faceDir.y = 0;
    // 捏点几乎在头显正下方时角度无意义：保持现状，避免 yaw 因噪声爆炸
    if (this.faceDir.lengthSq() < 0.05 * 0.05) return;
    this.faceDir.applyQuaternion(
      layoutRoot.getWorldQuaternion(this.layoutQuat).invert(),
    );
    // 内容正面是局部 +Z（面板 PlaneGeometry 法线朝 +Z、单面渲染）：
    // Ry(θ)·(0,0,1)=(sinθ,cosθ)=(dx,dz) → θ=atan2(dx,dz)
    const targetYaw = Math.atan2(this.faceDir.x, this.faceDir.z);
    const oldYaw = yawRoot.rotation.y;
    // 归一化到 (-π, π]，避免阻尼绕远路
    let diff = (targetYaw - oldYaw) % (Math.PI * 2);
    if (diff > Math.PI) diff -= Math.PI * 2;
    if (diff < -Math.PI) diff += Math.PI * 2;
    if (Math.abs(diff) < 1e-4) return;
    // 轻阻尼消除起手猛甩；松手边沿 snap 直接对准
    const newYaw = oldYaw + diff * (snap ? 1 : Math.min(1, delta * 12));
    // 补偿平移：R(θ)·p 随 yaw 变化，反向补进 yawRoot.position 使捏点钉在原地
    this.rotBefore.copy(this.handle.mesh.position).applyAxisAngle(this.upAxis, oldYaw);
    this.rotAfter.copy(this.handle.mesh.position).applyAxisAngle(this.upAxis, newYaw);
    yawRoot.position.add(this.rotBefore.sub(this.rotAfter));
    yawRoot.rotation.y = newYaw;
  }
}
