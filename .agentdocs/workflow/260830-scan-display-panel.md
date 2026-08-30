# 校准环节显示开关面板（260830）

## 背景与目标

用户在校准（`scanning`）环节观察到明显掉帧，怀疑与头显中同时渲染相机画面有关，需要真机 A/B 定位。此前左手手背面板仅在 following/celebrating 工作，相机画面与调试日志 HUD 在校准全程强制显示、无任何开关。

目标：复用手背菜单交互框架，校准环节也能弹出面板，只含两个开关 —— 相机画面显示 / 日志面板显示。隐藏只停渲染、不停采集与检测。

## 方案

- 新信号 `viewfinderVisible` / `hudVisible`（`src/app/state.ts`，默认 true，会话级不持久化）。
- 取景器：`ViewfinderService` 把可见性收敛为 `flowOpacity × userVisible`（`applyVisibility`），`begin()` 复位与转场淡出自动被用户开关覆盖。
- HUD：`DiagnosticsSystem` 订阅 `hudVisible`，隐藏期跳过 4Hz 重绘，重新显示强制刷新；头部错误牌不受影响。
- 面板：`ControlPanelSystem` 新增 `scan` 布局（scanCam/scanLog 两键，`toggle` 语义 active=开=绿+右侧 开/关 状态字）；阶段门控放宽到非 idle；进入/离开 scanning 时自动收起；扫描期 `setExpanded` 不向跟随系统广播（不冻结魔方补间）。
- 校验：`scripts/check-panel-ui.mts` 新增 scan 用例（5d/5e/5f）与 `panel-preview-scan.svg` 预览。

## 性能预期（用户真机 A/B 用）

- 关相机画面：省每帧 1280×960 视频纹理 CPU→GPU 上传（≈4.7MB/帧）与合成；检测 5Hz CPU 照跑，扫描可继续推进。
- 关日志面板：省 4Hz 1320×800 canvas 重绘与上传。
- 两个都关仍掉帧 → 瓶颈在相机管线/检测/合成器，另查。

## TODO

- [x] state.ts 新增两信号
- [x] 取景器可见性收敛 + 订阅
- [x] HUD 显示开关接入
- [x] ControlPanelSystem scan 布局 + 门控 + toggle 绘制
- [x] check-panel-ui.mts scan 用例（全绿，预览目检通过）
- [x] tsc --noEmit 通过
- [x] 浏览器验证（模拟双手 poke）：
  - 唤醒手势在 scanning 阶段触发面板弹出（标题「校准 · 显示设置」+ 双绿「开」键）
  - poke「相机画面」：取景器实体 `Visibility.isVisible` 翻 false，键变「关」；抬手再按恢复 true，键变「开」
  - poke「日志面板」：低头视角下 HUD 消失；抬手再按 HUD 恢复
  - 修复一处验证中发现的回归：scanning→following 相位收起需跳过教学期（teachUntil ≥ 0），否则首次教学的自动展开被清掉
- [x] autodemo 回归（部分）：桌面无法注入键盘/URL 参数触发 autodemo；跟随布局由离线校验 5a/5b/5c 覆盖，转场收起逻辑经代码路径审查
- [ ] 真机手势交互 + 掉帧 A/B 验证（用户）

## 模拟手验证的操作要点（复用）

模拟手 identity 朝向下关节偏移：食指尖 ≈ 手根 + (−0.034, +0.067, −0.037)（右手，左手 x 镜像）。
布局根按头显 yaw 锚定（本次 180° 翻转需转头对准）。左手 (0.25,1.35,0.45)，右手 (0.25,1.343,0.588)
使食指尖落入激活区（左 middleMC + 手背法向×5cm）；面板锚定收敛后按 localY/localZ 反推按压点。
