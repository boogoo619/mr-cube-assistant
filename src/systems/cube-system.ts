/**
 * CubeSystem — 虚拟魔方实体与文字面板卫星（提示/倒数）的宿主。
 * 魔方本体与面板位置为运行时驱动，故由代码创建（createTransformEntity），
 * 场景 JSON 仅保留静态光照。
 */

import {
  createSystem,
} from '@iwsdk/core';
import { VirtualCubeView } from '../app/cube-view';
import { TextPanel } from '../app/text-panel';
import { Ease, TweenManager } from '../app/tween';
import { VirtualCubeTag } from '../app/tags';
import { handleVisibilityForAnchoring, layoutRoot } from '../app/layout';

/** 魔方与卫星面板的档位预设（布局局部坐标：原点=脚下，-Z=用户前方） */
export const PLACEMENTS = {
  scan: { pos: [-0.3, 1.42, -0.54], scale: 0.85, hint: [-0.3, 1.24, -0.5] },
  baseline: { pos: [0, 1.44, -0.52], scale: 1.0, hint: [0, 1.24, -0.48] },
  work: { pos: [0, 1.5, -0.5], scale: 1.0, hint: [0, 1.31, -0.46] },
} as const;

export type PlacementName = keyof typeof PLACEMENTS;

class PlacementTweener {
  private tween = new TweenManager();
  constructor(
    private cube: VirtualCubeView,
    private hint: TextPanel,
  ) {}

  set(name: PlacementName, animated = true): Promise<void> {
    const p = PLACEMENTS[name];
    return new Promise((resolve) => {
      if (!animated) {
        this.cube.root.position.set(p.pos[0], p.pos[1], p.pos[2]);
        this.cube.root.scale.setScalar(p.scale);
        this.hint.group.position.set(p.hint[0], p.hint[1], p.hint[2]);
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
            fromP.x + (p.pos[0] - fromP.x) * t,
            fromP.y + (p.pos[1] - fromP.y) * t,
            fromP.z + (p.pos[2] - fromP.z) * t,
          );
          const s = fromS + (p.scale - fromS) * t;
          this.cube.root.scale.setScalar(s);
          this.hint.group.position.set(
            fromH.x + (p.hint[0] - fromH.x) * t,
            fromH.y + (p.hint[1] - fromH.y) * t,
            fromH.z + (p.hint[2] - fromH.z) * t,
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
}) {

  init(): void {
    cubeView = new VirtualCubeView();
    hintPanel = new TextPanel({
      widthPx: 1024,
      heightPx: 200,
      worldW: 0.56,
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
    // 常驻内容统一挂在 layoutRoot 下：进入 MR 时按头显朝向整体锚定到正前方
    this.world.createTransformEntity(layoutRoot);
    layoutRoot.add(cubeView.root);
    layoutRoot.add(hintPanel.group);
    layoutRoot.add(countdownPanel.group);

    placements = new PlacementTweener(cubeView, hintPanel);
    placements.set('scan', false);
    hintPanel.setText('');
    cubeView.setAllGray();
  }

  update(delta: number): void {
    // 进入沉浸会话（或重进）时把内容锚定到用户当前视线正前方
    handleVisibilityForAnchoring(this.world);
    cubeView.update(delta);
    placements.update(delta);
    // 倒数面板跟随魔方上方
    countdownPanel.group.position.set(
      cubeView.root.position.x,
      cubeView.root.position.y + 0.22,
      cubeView.root.position.z + 0.02,
    );
  }
}
