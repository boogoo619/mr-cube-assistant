/**
 * UI 音效 — AudioUtils 一次性实体播放。
 */

import { AudioUtils, type World } from '@iwsdk/core';

export type SfxName =
  | 'shutter'
  | 'click'
  | 'tick'
  | 'go'
  | 'pop'
  | 'success'
  | 'error';

const SRC: Record<SfxName, string> = {
  shutter: './audio/shutter.wav',
  click: './audio/click.wav',
  tick: './audio/tick.wav',
  go: './audio/go.wav',
  pop: './audio/pop.wav',
  success: './audio/success.wav',
  error: './audio/error.wav',
};

let world: World | null = null;

export const Sfx = {
  init(w: World): void {
    world = w;
  },
  play(name: SfxName, volume = 1): void {
    if (!world) return;
    try {
      AudioUtils.createOneShot(world, SRC[name], { volume });
    } catch (e) {
      // 音频加载未完成等异常不阻断流程
      console.warn(`[sfx] ${name} failed`, e);
    }
  },
};
