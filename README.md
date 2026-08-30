# 魔方助手 · MR 魔方跟随解题助手

> 戴上 Meta Quest 3，在 MR 中扫描手中真实魔方，跟随悬浮在面前的虚拟镜像魔方，
> 零门槛地复原三阶魔方。全程不出现任何公式记号 —— 指令只有"哪个方位的层、往哪个方向转"。

基于 IWSDK（three.js + ECS）+ Vite 的纯前端 WebXR 应用，无后端、求解可离线。
设计文档见 [DESIGN.md](./DESIGN.md)。

## 开发

```sh
npm install
npm run dev          # 托管浏览器（含 Quest 3 模拟器）
npm run typecheck    # tsc --noEmit
node scripts/gen-audio.mjs                    # 重新生成 UI 音效
npx esbuild scripts/logic-check.ts --bundle --platform=node --format=esm --outfile=artifacts/logic-check.mjs && node artifacts/logic-check.mjs   # 纯逻辑交叉验证
```

调试捷径（桌面/模拟器，`src/systems/keyboard-debug-system.ts`）：

- `?autodemo=1` — 全自动演示（合成扫描 → 跟随 → 完成），浏览器端到端验证
- `E` 面板开合 · `←/→` 上一步/下一步 · `A` 切自动/手动 · `1/2/3` 速度档
- `S` 注入合成扫描 · `R` 重新扫描

## 结构

```
src/
  lib/                    纯逻辑（node 可测，无框架依赖）
    cube/model.ts         54 贴纸几何模型：整数 90° 旋转群、层转置换、
                          Kociemba 串、合法性校验（角/棱定向、奇偶）
    cube/scan-path.ts     翻滚引导路径（下翻×3 + 转体）、采集映射、基准朝向推导
    vision/grid-detector  HSV 颜色分割 → 主轴角度 → 九宫格采样（纯 JS）
    solver/               cubejs（Web Worker）封装 + 24 朝向共轭择优（B 面最少）
    follow/instructions   人话指令与文案
  app/                    视图与共享状态：cube-view（贴纸/层动画/箭头）、
                          tween、canvas 文字面板、手部采样、音效
  systems/                ECS 系统：相机取景器、扫描状态机（阶段 0-5 + 单面重扫）、
                          跟随状态机（手动循环/自动步进/冻结倒数）、控制面板
                          （跟手锚定阻尼 + 两段式 poke + 长按重扫）、庆祝、调试
public/scenes/            场景 JSON（静态光照；魔方与面板由代码创建）
scripts/                  逻辑验证脚本、音效合成
```

## 关键设计对齐

- 一个虚拟魔方贯穿全程：扫描时灰色教具逐步点亮，转场上移即成镜像魔方
- 扫描：任意面开始 + 引导式翻滚，连续 ~0.5s 稳定识别自动捕获（快门音 + 点亮）
- 校验失败 → 高亮可疑面单面重扫；绿前基准锁定（相机检测中心块为绿色）
- 跟随：Kociemba 近优解（≤22 步），24 朝向共轭把 B 面步数压到最少；
  开场 3-2-1 倒数给玩家就位（与面板恢复共用同一倒数）；每步四件套（层高亮 + 弧形箭头 + 人话文案 + 进度）
- 手动：无限循环（0.8s 转动 → 停顿 → 0.3s 倒放复位）；自动：6/4/2.5s 三档
- 面板：左手腕上 10cm 锚定（整体向小指侧偏 3cm）+ λ≈4 阻尼；触发点在手背中心
  拇指侧偏 3cm 上方，食指接近 <6cm 展开，远离激活点与面板均 >13cm 收起；
  展开瞬间指尖下的键预闭锁（撤出后方可按，防"展开即压键"）；展开即冻结、
  收起倒数 3 秒恢复（可取消）；长按重扫 0.5s 环形进度
- 拖拽：魔方 + 提示面板 + 诊断 HUD 挂同一 dragRoot/yawRoot 组，捏住面板下方
  胶囊手柄可整体拖到任意位置（胶囊带不可见加粗命中代理，握着真魔方也能捏中）；
  拖动中整组绕捏点竖直轴正对头显（不改俯仰/滚转），手柄亮青白光；
  baseline/work 档随 HUD 开关联动：HUD 隐藏时保持扫描位不做"右移居中"，
  显示时左移让出俯视视线
