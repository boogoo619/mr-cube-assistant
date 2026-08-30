# 魔方助手 · 代理文档索引

## 产品文档
`prd/design.md` 不存在 — 产品设计在仓库根 `DESIGN.md`（含 §4/§5 扫描流程、§7 手背控制面板规范），修改流程或面板交互前必读。

## 前端文档
`frontend/architecture.md` 不存在 — 架构约定见仓库根 `CLAUDE.md`（IWSDK 项目结构与陷阱表）。
关键跨文件事实（源码可直接验证，此处仅作导航）：
- 全部 3D 内容由系统程序化创建，资产清单为空（`src/assets.ts`）；无 UIKitML 面板，UI 一律 Canvas 贴图。
- 跨系统状态集中在 `src/app/state.ts` 的 signal；系统间命令走导出单例（`scanFlow` / `followFlow` / `viewfinder`）。
- 布局四层嵌套：`layoutRoot`（会话锚定，进 MR 按头显 yaw 摆正前方）→ `dragRoot`（拖拽偏移层，实体挂 OneHandGrabbable，**只归 GrabSystem 的 handle 写**，其他代码不得改它的任何变换字段）→ `yawRoot`（朝向层，CubeSystem 拖动中绕捏点转向头显：改 rotation.y 的同时补偿 position 使捏点世界位置不动，否则与 handle 的"捏点跟手"形成反馈回路，表现为频闪/不跟手；捏点距头显水平 <5cm 时冻结朝向防 atan2 奇点；内容正面=局部 +Z——面板 PlaneGeometry 法线朝 +Z 单面渲染，朝向公式用 atan2(dx,dz) 让 +Z 指向头显）→ 魔方/提示/倒数面板 + 诊断 HUD（档位补间局部坐标）。需要跟随魔方整组移动的常驻内容必须挂 `yawRoot`。
- 拖拽命中：grab 指针碰撞球心在掌心（grip space），半径固定 7cm；细胶囊视觉 + 不可见加粗命中代理（`DragHandle.hitMesh`，visible=false 不影响命中求交）保证握着真魔方（掌心距胶囊 8-10cm）也能捏中。HUD/魔方/面板子树均 `deny: 'grab'`，只有胶囊可抓。
- 档位与 HUD 联动：`PlacementTweener`（cube-system）对 baseline/work 档按 `hudVisible` 信号定水平位——隐藏=保持扫描位 x=-0.3（**不做"右移居中"**，用户明确要求），显示=-0.4 左移让位地面 HUD；scan 档豁免（取景器标定布局）。`hudVisible` 翻转时按当前档位重补间。
- 手势 pinch 抓取由 `iwsdk.config.json` 的 `features.grabbing.useHandPinchForGrab` 全局开启（框架自动注册 GrabSystem）；魔方/面板子树设 `pointerEventsType = { deny: 'grab' }` 排除误抓，只有胶囊手柄可抓。
- UI 离线校验基建：`scripts/check-panel-ui.mts`（手背面板几何+绘制）、`scripts/check-hud-layout.mts`（TextPanel），配合 `scripts/panel-stubs/`、`scripts/follow-stubs/` 桩离线驱动真实代码路径。新增/修改面板控件必须同步扩展这两个脚本。

## 当前任务文档
`workflow/260830-scan-display-panel.md` - 校准环节显示开关面板（相机画面/日志面板），复用手背菜单交互
`workflow/260830-celebration-dance.md` - 完成庆祝改造：纯色还原态 + CubeDance 舞蹈 + 波次彩纸（待用户头显验收舞感）

## 全局重要记忆
- 面板类 UI 改动的验证链固定为：`npx tsc --noEmit` → `node scripts/check-panel-ui.mts`（或对应 check 脚本）→ 浏览器 `E` 键展开 + `browser_screenshot`；真机手势交互只能由用户验证。
- 端到端视觉验证备选链（托管浏览器无法导航 URL、osascript 无辅助功能权限时可用）：项目 node_modules 里有 playwright，起无头 chromium 访问 `https://127.0.0.1:8081/?autodemo=1`（注意 vite 是 **https** 自签名，需 `ignoreHTTPSErrors`），autodemo 全自动跑「合成扫描→跟随→完成」，定时截图后用视觉模型读图断言。`.agentdocs/workflow/done/260830-step-tilt.md` 有完整用例。**但视觉/交互效果以用户在头显中的直接验证为准（用户明确要求）：默认不主动跑截图+读图链，仅当用户要求或需要客观记录时使用，以节省迭代成本。**
- 显示类开关（`viewfinderVisible` / `hudVisible`）只停渲染、绝不停采集与检测 — 检测是扫描状态机的输入。
- 手背面板触发几何（260830 起）：触发点 = 中指掌骨向拇指侧偏 3cm + 手背法向 5cm；面板沿掌平面侧向轴向小指侧偏 3cm，与触发点侧向错位 6cm；阈值 <6cm 展开 / 双条件（激活点与面板中心均 >13cm）收起；展开瞬间指尖下的键预闭锁防"展开即压键"。改触发/锚定几何必须同步扩 `check-panel-ui.mts` 用例 8-11。
- 面板 poke 滞回（260830 起）：压至键面下 3mm 触发，解锁需抬过键面 8mm（`RELEASE_ABOVE`）或离开键矩形；深度穿透不解锁（与长按"穿透不取消"一致）。用例 11 断言抖动/穿透不重触发。若再出现"按一次反复触发"，优先怀疑此滞回窗被改小。
- 手部视觉模型已禁用（260830 起）：框架 `XRInputManager` 每帧强制 `visual.model.visible = isPrimary`，绕过 `toggleVisual(false)` 的 `visualsEnabled` 标志，故单靠 toggleVisual 手模型仍渲染。禁用 = `disableHandVisuals`（关标志，跳过逐帧关节矩阵同步）+ `stripHandVisualModels`（每帧把模型移出场景图兜底），两助手在 `src/app/hands.ts`，由 `ControlPanelSystem` 挂载（init 调前者、update 首行调后者）。关节追踪/pinch 抓取/面板判定不受影响。
- 模拟手验证：左手根 (0.25,1.35,0.45)、右手根 (0.28,1.343,0.588)（右手食指尖 = 根 + (-0.034,0.067,-0.037)，拇指侧 = +X）可稳定触发展开；头显需 yaw 180° 朝 +Z 才能看到内容；小指侧探测点 (0.20,1.343,0.588) 不应触发展开（回归用）。
- 真机照片基准 `verification-images/` 仅本地保留、已入 .gitignore（20260830 发布公开仓库时已从全部 git 历史清除，远程为 github.com/boogoo619/mr-cube-assistant）。`scripts/photo-check.ts` 依赖该目录，新克隆环境缺失时脚本自动跳过——这是预期行为，不要试图把照片重新提交入库。
- 仓库中曾混入异物目录 `triathlon/`（另一项目的 Strava 训练数据，20260830 已删除，未进过 git 历史）。若再现陌生目录，先确认归属再处理。
