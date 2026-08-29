# IWSDK 项目初始化与部署流程（可复用手册）

> 适用于其他项目从零搭建 IWSDK（Meta Immersive Web SDK）工程。
> 本文档记录的是在本机实际执行并验证过的流程（SDK v0.5.3，2026-08 验证）。
> 参考：官方文档 https://iwsdk.dev/guides/01-project-setup.html ・ 源码 https://github.com/facebook/immersive-web-sdk

## TL;DR 最快路径

```bash
# 1. 脚手架（当前目录原地生成，VR + TypeScript）
npm create @iwsdk@latest -- . --yes --force --target vr --language ts \
  --install --git --no-locomotion --no-grabbing --no-physics

# 2. 补跑被 npm allow-scripts 拦掉的 postinstall（见 §3.1）
npm approve-scripts esbuild onnxruntime-node protobufjs @meta-quest/metavr
npm rebuild esbuild onnxruntime-node protobufjs @meta-quest/metavr

# 3. reference 知识库预热（若步骤 1 已成功可跳过；失败则重跑，支持续传）
npx iwsdk reference warmup

# 4. 启动 / 验证 / 关闭
npx iwsdk dev up
npx iwsdk dev status   # 确认 running: true, browserConnected: true
npx iwsdk dev down
```

完成后 `.mcp.json` 已注册 3 个 MCP server，Claude Code / Cursor 等进入项目目录即自动发现，无需额外配置。

---

## 1. 前置条件

| 项 | 要求 | 说明 |
|---|---|---|
| Node.js | 官方文档 ≥ 20.19；package.json engines 为 `>=20.19 <21 ‖ >=22.12 <23 ‖ >=24` | 注意 21.x / 23.x 不受支持；本机 v26.3.0 验证通过 |
| npm | 本机 11.16（带 allow-scripts 安全策略） | 该策略会拦截第三方包的 postinstall，见 §3.1 |
| 浏览器 | Chrome / Edge / Firefox / Safari 任一 | 开发时由 CLI 托管一个 Playwright Chromium |
| Quest 真机 | 可选 | 内置 IWER 模拟器，无头显也能完整开发调试 |

## 2. 脚手架参数说明

生成器 `@iwsdk/create` 支持完整非交互参数（`--help` 查看全部）。常用组合：

```bash
npm create @iwsdk@latest -- <目标目录> --yes --force \
  --target vr|ar|browser --language ts|js \
  --install --git \
  [--no-]locomotion [--no-]grabbing [--no-]physics \
  [--no-]scene-understanding [--no-]environment-raycast   # 仅 AR
  [--skip-reference-warmup]
```

| 参数 | 说明 |
|---|---|
| `<目标目录>` | 传 `.` 表示在当前目录原地生成 |
| `--yes` | **非交互模式开关。高级 flag（--target/--language/feature 等）必须配合它才生效**，否则生成器无视参数、回落到交互式提问并挂起 |
| `--force` | 目标目录非空时必需。只覆盖**冲突的生成文件**，已有业务文档（如 DESIGN.md）不会被动 |
| `--target` | vr / ar / browser（desktop 3D）三种起点 |
| `--install` / `--git` | 脚手架后立即 npm install / git init |
| `--no-locomotion` 等 | 功能开关按项目需要取舍；原地操作类应用（如魔方助手）一般全关 |
| `--skip-reference-warmup` | 网络差时可先跳过，之后手动 `npx iwsdk reference warmup` |

脚手架自动完成的三件事（无需手动）：

1. `npm install`
2. reference 知识库预热（下载语料 + ~120MB 模型，供 `iwsdk-reference` MCP server 用）
3. **对所有支持的编码工具写入 MCP 适配器配置**：`.mcp.json`、`CLAUDE.md`、`AGENTS.md`、`.cursor/`、`.codex/`、`.agents/`、`opencode.json`、`.vscode/`。没有"选择哪个 AI 工具"的提问，是全量配置

### 注意事项

- **包名清洗**：原地生成（`.`）时 package.json 的 name 取自目录名并做 URL-safe 清洗；**中文目录名会整体被清洗掉，fallback 成 `iwsdk-app`**。不产生影响，介意可在生成后手改 package.json。
- 端口由 Vite 决定，**不要硬编码**，以 `npx iwsdk dev status` 报告的 URL 为准。

## 3. 已知坑与处理

### 3.1 npm allow-scripts 拦截 postinstall

**现象**：install 输出 `npm warn allow-scripts 4 packages have install scripts not yet covered by allowScripts`，以下包的 postinstall 未执行：
`esbuild`、`onnxruntime-node`（`iwsdk-reference` 的推理依赖）、`protobufjs`、`@meta-quest/metavr`。

**处理**（批准并补跑）：

```bash
npm approve-scripts esbuild onnxruntime-node protobufjs @meta-quest/metavr
npm rebuild esbuild onnxruntime-node protobufjs @meta-quest/metavr
```

批准记录会写入 package.json 的 `allowScripts` 字段，同一项目只需做一次。

### 3.2 reference 预热超时

**现象**：脚手架阶段报 `IWSDK reference initialization failed ... timed out after 120 seconds`（模型从 CloudFront 下载，网络慢时 120s 上限不够）。

**处理**：不影响工程生成，直接重跑即可，**支持断点续传**：

```bash
npx iwsdk reference warmup    # 成功返回 "ok": true
npx iwsdk reference status    # 随时查看状态
```

若报 `Reference warmup is already running under pid <N>`，说明脚手架触发的下载进程还活着：`ps -p <N>` 观察，等它退出后重跑（已下载部分不会浪费）。

## 4. 验证清单

```bash
# 1) reference 就绪
npx iwsdk reference status        # 期望 ready / warmupRequired: false

# 2) dev 会话启动、托管浏览器连接
npx iwsdk dev up
npx iwsdk dev status              # 期望 running: true, browserConnected: true

# 3) MCP server 握手（验证 agent 接入入口）
node -e "
const {spawn}=require('child_process');
const p=spawn('node',['node_modules/@iwsdk/cli/dist/cli.js','mcp','stdio'],{stdio:['pipe','pipe','pipe']});
p.stdout.on('data',c=>{if(c.includes('\"id\":1')){console.log(c.toString());p.kill();process.exit(0);}});
p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'smoke',version:'0'}}})+'\n');
setTimeout(()=>{console.error('no response');p.kill();process.exit(1);},10000);
"
# 期望输出 {"result":{...,"serverInfo":{"name":"iwsdk-runtime",...}}}

# 4) 收尾
npx iwsdk dev down                # 期望 stopped: true
```

注意：macOS 无 `timeout` 命令（GNU coreutils 的 `gtimeout` 才有），验证脚本里别用 `timeout N cmd` 形式，会静默失败（exit 127）。

## 5. 日常命令

| 命令 | 说明 |
|---|---|
| `npm run dev` | 启动 CLI 托管的开发会话（前台，打开应用） |
| `npm run dev:status` | 查看运行时 URL / 端口 / 适配器状态 |
| `npm run dev:down` | 停止托管运行时 |
| `npm run build` / `npm run typecheck` | 构建 / `tsc --noEmit` |
| `npm run reference:warmup` / `reference:status` | 知识库预热 / 状态 |
| `npx iwsdk adapter sync` | 重新同步各编码工具的适配器配置（新增工具或配置损坏时） |
| `npx iwsdk mcp inspect --tool <name>` | 查看某 MCP 工具的准确参数 schema（写 agent 提示词前先查这个，别猜参数） |

## 6. Agent 工具（随脚手架自动配好）

`.mcp.json` 注册的三个 server：

| Server | 用途 |
|---|---|
| `iwsdk-runtime` | 39 个 MCP 工具：XR 会话模拟（位姿/输入）、场景组合与检查、浏览器截图/console、ECS 暂停/单步/快照 diff |
| `iwsdk-reference` | IWSDK 语义代码搜索 + API 知识库（依赖 §3.2 的预热） |
| `metavr` | Quest 设备管理、Meta 3D 资产搜索、文档查询 |

架构：MCP stdio → WebSocket → Vite dev server → Playwright 托管 Chromium 中的 **IWER 模拟运行时**。即 agent 看到和操作的是模拟器；**真机回归仍需手动**，可通过 `dev status` 里的 network URL（如 `https://<局域网IP>:<port>/`）在 Quest Browser 访问。

运行模式：默认 Collaborate（浏览器可见、人机共用）；Agent 模式为 headless 无界面，供无人值守自治开发。
