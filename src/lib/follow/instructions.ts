/**
 * 人话指令与提示文案 — 全程不出现公式记号（DESIGN §1 零理解门槛）。
 */

import type { FaceLetter, Move } from '../cube/model';

/** 层转动方向已按几何模型数值验证：
 *  U 顺 → 顶层贴纸向左；D 顺 → 底层向右；R 顺 → 右列向上；L 顺 → 左列向下。 */
const MOVE_TEXT: Record<FaceLetter, [string, string, string]> = {
  U: [
    '最上面一层，向左转 90°',
    '最上面一层，转半圈',
    '最上面一层，向右转 90°',
  ],
  D: [
    '最下面一层，向右转 90°',
    '最下面一层，转半圈',
    '最下面一层，向左转 90°',
  ],
  R: [
    '右手边这一列，向上转 90°',
    '右手边这一列，转半圈',
    '右手边这一列，向下转 90°',
  ],
  L: [
    '左手边这一列，向下转 90°',
    '左手边这一列，转半圈',
    '左手边这一列，向上转 90°',
  ],
  F: [
    '正对你的一面，顺时针转 90°',
    '正对你的一面，转半圈',
    '正对你的一面，逆时针转 90°',
  ],
  B: [
    '后面那一层，绕到背后照箭头转 90°',
    '后面那一层，转半圈',
    '后面那一层，绕到背后照箭头转 90°',
  ],
};

export const moveInstruction = (move: Move): string =>
  MOVE_TEXT[move.face][move.turns - 1];

export const progressText = (step: number, total: number): string =>
  `第 ${step + 1} / ${total} 步`;

/** 扫描阶段提示语 */
export const SCAN_PROMPTS = {
  welcome: '拿起魔方，任意一面朝前，举到取景框里',
  capturedFirst: (next: number) => `很好！已扫 ${next} 面，跟着魔方往下翻一面`,
  rollPrompt: (scanned: number) => `照着示范翻魔方 · 已扫 ${scanned}/6 面`,
  duplicate: '这面扫过啦，翻另一边',
  validating: '检查扫描结果…',
  invalid: (face: string) => `${face}这面可能扫歪了，翻回来对着镜头重扫一次`,
  baseline: '把魔方的绿色面转向自己，我们开始',
  baselineWaiting: '再转一下，让绿色面正对取景框',
  transitioning: '跟我来，照着做就够了',
  tooDark: '光线有点暗，换个亮一点的地方',
  tooFar: '凑近一点，让魔方填满取景框',
} as const;

/** 面字母 → 用户语言 */
export const FACE_TEXT: Record<FaceLetter, string> = {
  U: '顶面',
  R: '右面',
  F: '正面',
  D: '底面',
  L: '左面',
  B: '背面',
};

export const COLOR_TEXT = {
  white: '白色',
  red: '红色',
  green: '绿色',
  yellow: '黄色',
  orange: '橙色',
  blue: '蓝色',
} as const;

/** 跟随阶段 */
export const FOLLOW_PROMPTS = {
  firstTimePanel: '右手食指靠近左手手背上方，打开控制',
  done: '复原了吗？照着做完就算成功。没复原就长按 ⟳ 重新扫描',
  solving: '计算最短解…',
} as const;
