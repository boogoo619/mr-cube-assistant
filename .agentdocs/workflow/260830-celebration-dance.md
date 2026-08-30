# 完成庆祝改造：纯色还原态 + 舞蹈动效 + 波次彩纸（260830）

## 背景与目标

原庆祝动画对 54 张贴纸逐帧写 HSL 彩虹色，玩家看到六面乱色，误以为自己没还原好。
目标：完成后魔方保持还原好的六面纯色（零颜色变化），改为整体"跳舞"欢快动效；彩纸烟花保留并增强。

## 方案

- **颜色**：删除 HSL 循环与 `celebrateT` 字段。贴纸真实颜色一直在 `StickerEntry.base`，庆祝开始时 `clearStepVisuals()` 已把 dim/flash 归位 → 六面自然恒为纯色，无需补色逻辑。
- **舞蹈**：新建 `src/app/cube-dance.ts`（`CubeDance`）。只写三个全仓库无写入者的属性，天然避开写冲突：
  - `root.rotation.y` —— 6s/圈展示自转（逐一展示纯色面）+ ±19° 跟拍扭摆。放 root 而非 yawRoot：yawRoot 归 `faceHead` 独占，root 是其子节点、父子叠加无冲突；只绕 Y 轴 → 内层 Y 向压扁恒对齐重力。
  - `tilt.position` —— 120 BPM 蹦跳（重拍 5cm/轻拍 2.2cm 交替）+ 横向碎步（±1.4cm 交替）。
  - `body.scale` —— 触地压扁 0.88/顶点伸展 1.12，xz 取 1/√sy 近似保体积。
  - 起舞 smoothstep 渐入半拍（RAMP=0.25s），避免首帧从静止突跳压扁。
  - 复位一律 `dance.stop()` 直接归零（不走补间）：重扫路径 `stopCelebrate` 与 `hardReset.cancelAll` 同 tick，补间会被杀在半途。三路覆盖：`stopCelebrate` / `hardReset` / `setAllGray`，均幂等。
  - `setPaused` 新增 `paused` 标志同步冻结舞蹈（面板呼出即冻结，与补间同语义）。
- **彩纸**（`celebration-system.ts`）：池 140→240；开场三连发踩 `DANCE_BEAT`（0/0.5/1.0s），之后每 4s 一波；喷泉（原点上移 CUBE_EXTENT 从顶面喷）与环形冠爆（均匀方位角水平绽开）交替；`spawnWave` 只认领死亡槽位（多波共存的关键）；每波 `Sfx.play('pop', 0.5)` 音画同拍；离开 celebrating 只停发波、在飞粒子自然落尽。
- **调试**：`FollowFlow.debugCelebrate()` + 键盘 `C`（修复 keyboard-debug-system 头注释已承诺但缺失的"C=直接完成"），浏览器秒进庆祝调舞感参数。

## 校验

- 新增 `scripts/check-celebrate-dance.mts`（15 项：舞蹈数学精确值/跨拍连续性、paused 门控、三路复位、54 贴纸颜色恒定、彩纸波次编排/池认领/退出落尽）。
- `scripts/check-rescan-reset.mts` C2 断言由 `celebrateT === -1` 改为行为断言（dance 未启动 + 三属性归零）。
- `scripts/follow-stubs/cube-system.ts` 桩补 `root: new Group()`（celebration-system 取喷发原点用）。

## TODO

- [x] cube-dance.ts 舞蹈驱动器（含渐入）
- [x] cube-view 接线（删 HSL/celebrateT、三路复位、paused）
- [x] celebration-system 波次双形态彩纸
- [x] debugCelebrate + KeyC
- [x] check-celebrate-dance.mts 全绿；check-rescan-reset / check-step-tilt 回归通过
- [x] tsc --noEmit 通过
- [ ] 用户头显验收舞感（参数集中在 cube-dance.ts 顶部常量，可按反馈微调）
