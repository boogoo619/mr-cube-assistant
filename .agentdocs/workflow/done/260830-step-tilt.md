# 260830 跟练步骤演示：魔方整体倾斜 + 箭头视觉强化

## 现状与问题

- 跟练阶段演示步骤时只演示箭头贴在目标面外侧，但用户正对魔方，只能看清 F 面；R/L/U/D 面步骤看不清箭头朝向。
- 箭头环半径 0.078 < 魔方半边长 CUBE_EXTENT 0.0846：B 面步骤箭头完全被魔方轮廓挡住。
- 箭头弧长固定 3.4 rad，不区分 90°/180° 转动。

## 方案（已与用户确认）

### 1. 整体倾斜（按步骤目标面，呈现系查表，与 rg 无关；幅度 20°——用户从 30° 下调）

| 目标面 | 旋转 | 备注 |
|---|---|---|
| R(+X) | yaw −20°（向左转） | 露右面 |
| L(−X) | yaw +20° | 对称 |
| U(+Y) | pitch +20°（前倾） | 露顶面 |
| D(−Y) | pitch −20°（后仰） | 用户确认对称 |
| F/B | 归零 | B 不转是用户明确要求，由放大箭头兜底 |

- 落点：`cubeView.root` 与 `body` 之间新增 `tilt` Group（分层单一写入者约定）。箭头是 body 子节点，随倾斜转且贴面。
- **映射与 rg 无关**：跟随阶段 `body.quaternion = quatOfRotation(rg)`，步骤面在呈现系法向 = `R(rg)·inv(rg)·n_std = n_std`。按面字母查表；按局部轴查表在 rg≠0 时会转错。
- 驱动：`FollowFlow.showStep()` 调 `cubeView.setStepTilt(step)`；`clearStepVisuals()` 归零；`hardReset()` 权威归零。slerp 测地线 0.4s `inOutQuad`，单 handle cancel 续走，不进 isAnimating。

### 2. 箭头强化

- 尺寸常量化放大：环半径 0.078→0.112（超轮廓 ~2.7cm，B 面弧段正面可见）、管径→0.0075、锥头→0.021/0.056、离面 0.016→0.05。
- 180°（turns=2）双箭头**共轴**（用户反馈修正：不允许同平面并排）：两弧单元沿面法向 n（旋转轴，局部 z）错开 ±0.03，近环离面 2.0cm/缩放 0.85，远环离面 8.0cm/缩放 0.85×1.2（用户要求远环放大 1.2 倍），同向；90° 单箭头。弧长不变。
- 倒数面板跟随高度 +0.22→+0.30 避让顶面大箭头（180° 远环顶约 +0.279）。

## TODO

- [x] 任务文档与索引登记
- [x] `src/lib/follow/step-tilt.ts` 纯映射
- [x] `src/app/cube-view.ts`：tilt 层 + setStepTilt + hardReset 归零 + 箭头双单元重构
- [x] `src/systems/follow-flow-system.ts`：showStep / clearStepVisuals 接入
- [x] `src/systems/cube-system.ts`：倒数面板高度避让（+0.22→+0.26）
- [x] `scripts/follow-stubs/cube-system.ts` 桩补 setStepTilt
- [x] `scripts/check-step-tilt.mts` 新测试（21 项全绿）+ 回归（follow-resume/rescan-reset/hud-layout/panel-ui 通过；check-parity 为存量 Node 26 解析问题，与本次无关）
- [x] 浏览器截图验证（无头 autodemo 两轮，F/U/L/R/D 的 90° 与 180° 全覆盖）

## 验证结论（2026-08-30，无头 autodemo 截图）

- F 面 90°/180°：不倾斜；逆时针锥头位置正确对调；180° 双平行箭头 ✓
- U 面 90°/180°：前倾露顶面，箭头贴顶面 ✓
- L 面 90°/180°：向右转露左面，箭头贴左面 ✓
- R 面 90°：向左转露右面，箭头贴右面 ✓
- D 面 90°：后仰露底面，箭头贴底面 ✓（浏览器俯视视角下横幅上缘与箭头下缘轻微接近，真机平视更宽松——待真机确认）
- 箭头环均超出魔方轮廓；倒数面板与大箭头无重叠
- 真机（Quest）效果待用户确认
