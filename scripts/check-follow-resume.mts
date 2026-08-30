/**
 * 面板改速后自动示范是否恢复 —— 离线回归（真实 FollowFlow 代码路径）。
 *
 * 复现用户报告：跟随阶段用左手面板调节演示速度后，
 * 自动示范不再向前继续，速度也观察不到变化。
 *
 * 驱动方式与 ControlPanelSystem.activate()/setExpanded() 调用
 * followFlow 的 API 完全一致（setPanelExpanded / speedStep / speedReset / setMode），
 * 用假时钟测量真实节奏：每步间隔 = ANIM_PLAY + SPEEDS[speed]。
 * 跟随开场经 3-2-1 倒数（与面板收起恢复共用 startCountdown），首步约 3s 播出。
 */
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const TMP = resolve(ROOT, '.tmp');
mkdirSync(TMP, { recursive: true });

const entryPath = resolve(TMP, 'follow-resume-entry.mjs');
const bundlePath = resolve(TMP, 'follow-resume-bundle.mjs');

writeFileSync(
  entryPath,
  `export { FollowFlowSystem, followFlow } from '${resolve(ROOT, 'src/systems/follow-flow-system.ts')}';
export { scanCompleted, panelExpanded, flowPhase } from '${resolve(ROOT, 'src/app/state.ts')}';
export { sim, cubeView, hintPanel, countdownPanel } from '${resolve(ROOT, 'scripts/follow-stubs/cube-system.ts')}';
export { sfxLog } from '${resolve(ROOT, 'scripts/follow-stubs/sounds.ts')}';
`,
);

/** 只把真实源码里的三处重依赖换成桩，其余全部走真实代码 */
const redirect = (name: string, filter: RegExp, target: string) => ({
  name,
  setup(b: import('esbuild').PluginBuild): void {
    b.onResolve({ filter }, () => ({ path: target }));
  },
});

const isFollowFlowImporter = (importer: string): boolean => importer.includes('follow-flow-system');

await build({
  entryPoints: [entryPath],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundlePath,
  logLevel: 'silent',
  plugins: [
    redirect('core-stub', /^@iwsdk\/core$/, resolve(ROOT, 'scripts/follow-stubs/core.ts')),
    {
      name: 'cube-stub',
      setup(b: import('esbuild').PluginBuild): void {
        b.onResolve({ filter: /^\.\/cube-system$/ }, (args) =>
          isFollowFlowImporter(args.importer)
            ? { path: resolve(ROOT, 'scripts/follow-stubs/cube-system.ts') }
            : undefined,
        );
      },
    },
    {
      name: 'sfx-stub',
      setup(b: import('esbuild').PluginBuild): void {
        b.onResolve({ filter: /^\.\.\/app\/sounds$/ }, (args) =>
          isFollowFlowImporter(args.importer)
            ? { path: resolve(ROOT, 'scripts/follow-stubs/sounds.ts') }
            : undefined,
        );
      },
    },
  ],
});

const DT = 1 / 60;
let importCount = 0;

/** 每个场景用独立模块实例（query 破坏缓存），避免 scanCompleted 订阅串台 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function freshFlow(): Promise<any> {
  const mod = await import(pathToFileURL(bundlePath).href + `?run=${++importCount}`);
  mod.sim.reset();
  mod.sfxLog.length = 0;
  const sys = new mod.FollowFlowSystem();
  sys.init();
  return { mod, flow: mod.followFlow };
}

const MOVES = [
  { face: 'U', turns: 1 },
  { face: 'R', turns: 1 },
  { face: 'F', turns: 1 },
  { face: 'D', turns: 1 },
] as const;

async function run(mod: unknown, flow: { update(d: number): void }, seconds: number): Promise<void> {
  const frames = Math.round(seconds / DT);
  for (let i = 0; i < frames; i++) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(mod as any).sim.advance(DT);
    await Promise.resolve();
    await Promise.resolve();
    flow.update(DT);
  }
}

// 常速节奏 = BASE_ANIM 1.5 + BASE_DWELL 2.5 = 4s/步；倍速 f 下间隔 = 4/f
const BASE_STEP = 4.0; // 必须与 follow-flow-system.ts 的 BASE_ANIM+BASE_DWELL 一致
const near = (v: number, expect: number, tol = 0.15): boolean => Math.abs(v - expect) <= tol;

interface Result {
  name: string;
  pass: boolean;
  detail: string;
}
const results: Result[] = [];
const check = (name: string, pass: boolean, detail: string): void => {
  results.push({ name, pass, detail });
  console.log(`${pass ? '✅' : '❌'} ${name} — ${detail}`);
};

// ---------------------------------------------------------------------------
// 场景 A：用户报告的主路径 —— 自动模式中面板展开 → 选速度 → 收起 → 倒数后应恢复
// ---------------------------------------------------------------------------
{
  const { mod, flow } = await freshFlow();
  mod.scanCompleted.value = { cells: [], rg: 0, moves: MOVES };
  flow.setPanelExpanded(true); // 面板唤醒（ControlPanel.setExpanded 的调用）
  flow.speedStep(1);
  flow.speedStep(1); // 用户连点两次「快一点」→ 2×
  await run(mod, flow, 6);
  check(
    'A1 展开期间冻结（设计行为）',
    mod.sim.turnCalls.length === 0,
    `6s 内转动 ${mod.sim.turnCalls.length} 次（期望 0：开场倒数被展开取消，首步未播）`,
  );
  flow.setPanelExpanded(false); // 右手远离 → 收起
  await run(mod, flow, 10);
  const calls = mod.sim.turnCalls;
  const resumed = calls.length >= 3;
  check(
    'A2 收起+倒数后自动示范恢复（用户主诉）',
    resumed,
    `收起 10s 后共转动 ${calls.length} 次（期望 ≥3：倒数结束立即续播）`,
  );
  if (resumed) {
    const gap1 = calls[2].t - calls[1].t;
    const gap2 = calls[3].t - calls[2].t;
    check(
      'A3 恢复后节奏 = 连点两次快一点（2×：4s/步 ÷2 = 2s/步）',
      near(gap1, BASE_STEP / 2) && near(gap2, BASE_STEP / 2),
      `步进间隔 ${gap1.toFixed(2)}s / ${gap2.toFixed(2)}s`,
    );
  } else {
    check('A3 恢复后节奏 = 连点两次快一点（2×：4s/步 ÷2 = 2s/步）', false, '未恢复，无间隔可测');
  }
}

// ---------------------------------------------------------------------------
// 场景 B：从不碰面板 —— 自动模式应一路播完并庆祝（防回归）
// ---------------------------------------------------------------------------
{
  const { mod, flow } = await freshFlow();
  mod.scanCompleted.value = { cells: [], rg: 0, moves: MOVES };
  await run(mod, flow, 30);
  check(
    'B 不碰面板时完整走通',
    mod.sim.turnCalls.length === 4 && flow.getState().celebrating,
    `${mod.sim.turnCalls.length} 次转动，celebrating=${flow.getState().celebrating}`,
  );
}

// ---------------------------------------------------------------------------
// 场景 C：选「悠闲」档 —— 恢复后节奏应为 6s/步（证明速度档真实生效）
// ---------------------------------------------------------------------------
{
  const { mod, flow } = await freshFlow();
  mod.scanCompleted.value = { cells: [], rg: 0, moves: MOVES };
  flow.setPanelExpanded(true);
  flow.speedStep(-1);
  flow.speedStep(-1); // 连点两次「慢一点」→ 0.5×
  await run(mod, flow, 6);
  flow.setPanelExpanded(false);
  await run(mod, flow, 20);
  const calls = mod.sim.turnCalls;
  const resumed = calls.length >= 3; // 开场倒数被展开取消后：3s 倒数 + 20s 内 8s/步 → ≥3 次
  check(
    'C 连点慢一点（0.5×）后恢复且节奏 = 8s/步',
    resumed && near(calls[2].t - calls[1].t, BASE_STEP / 0.5),
    resumed ? `步进间隔 ${(calls[2].t - calls[1].t).toFixed(2)}s` : `未恢复（${calls.length} 次转动）`,
  );
}

// ---------------------------------------------------------------------------
// 场景 D：手动 → 自动（面板仍展开）→ 收起 —— 同一恢复路径
// ---------------------------------------------------------------------------
{
  const { mod, flow } = await freshFlow();
  mod.scanCompleted.value = { cells: [], rg: 0, moves: MOVES };
  flow.setPanelExpanded(true);
  await run(mod, flow, 3);
  flow.setMode('manual'); // 面板点「切到手动」
  await run(mod, flow, 2);
  flow.setMode('auto'); // 面板点「切到自动」，面板仍展开 → 冻结
  const callsBefore = mod.sim.turnCalls.length;
  await run(mod, flow, 2);
  const frozenOk = mod.sim.turnCalls.length === callsBefore;
  flow.setPanelExpanded(false);
  await run(mod, flow, 8);
  const forwardAfter = mod.sim.turnCalls.slice(callsBefore).filter((c: { reverse: boolean }) => !c.reverse);
  check(
    'D 手动→自动（展开）收起后恢复',
    frozenOk && forwardAfter.length >= 2,
    `冻结期静止=${frozenOk}，收起后正向转动 ${forwardAfter.length} 次`,
  );
}

// ---------------------------------------------------------------------------
// 场景 E：倒数期间再靠近 → 取消；再次收起 → 仍应恢复
// ---------------------------------------------------------------------------
{
  const { mod, flow } = await freshFlow();
  mod.scanCompleted.value = { cells: [], rg: 0, moves: MOVES };
  flow.setPanelExpanded(true);
  await run(mod, flow, 3);
  flow.setPanelExpanded(false); // 开始 3s 倒数
  await run(mod, flow, 1);
  flow.setPanelExpanded(true); // 倒数中再靠近 → 取消
  await run(mod, flow, 4);
  const canceledOk = mod.sim.turnCalls.length === 0; // 开场倒数与恢复倒数均被靠近取消，全程零转动
  flow.setPanelExpanded(false); // 再次收起
  await run(mod, flow, 8);
  check(
    'E 倒数取消后再次收起仍恢复',
    canceledOk && mod.sim.turnCalls.length >= 2,
    `取消期间静止=${canceledOk}，再次收起后转动 ${mod.sim.turnCalls.length} 次`,
  );
}

// ---------------------------------------------------------------------------
// 场景 F：菜单呼出 → 补间暂停（含当前动画）；收起 → 恢复
// ---------------------------------------------------------------------------
{
  const { mod, flow } = await freshFlow();
  mod.scanCompleted.value = { cells: [], rg: 0, moves: MOVES };
  mod.cubeView.pausedLog.length = 0;
  flow.setPanelExpanded(true); // 呼出菜单
  flow.setPanelExpanded(true); // 重复呼出（幂等）
  flow.setPanelExpanded(false); // 收起
  const log = mod.cubeView.pausedLog;
  check(
    'F 面板呼出即时暂停示范、收起恢复',
    log.length === 3 && log[0] === true && log[1] === true && log[2] === false,
    `setPaused 序列 ${JSON.stringify(log)}`,
  );
}

// ---------------------------------------------------------------------------
// 场景 G：跟随开场 3-2-1 倒数 —— 绿面锁定转场后给玩家 3 秒就位，结束立即播首步
// ---------------------------------------------------------------------------
{
  const { mod, flow } = await freshFlow();
  mod.countdownPanel.log.length = 0;
  mod.scanCompleted.value = { cells: [], rg: 0, moves: MOVES };
  await run(mod, flow, 2.9);
  const digits = mod.countdownPanel.log.join(',');
  check(
    'G1 开场先倒数不播步（3 秒内零转动）',
    mod.sim.turnCalls.length === 0 && digits === '3,2,1',
    `2.9s 内转动 ${mod.sim.turnCalls.length} 次，倒数数字 ${digits}`,
  );
  await run(mod, flow, 0.3);
  const first = mod.sim.turnCalls[0];
  check(
    'G2 倒数结束立即播首步',
    mod.sim.turnCalls.length === 1 &&
      first !== undefined &&
      near(first.t, 3.0, 0.05) &&
      first.face === MOVES[0].face,
    `首步 ${first ? `${first.face}@${first.t.toFixed(2)}s` : '未播出'}（期望 ${MOVES[0].face}@3.0s）`,
  );
  check(
    'G3 倒数配 3 声 tick、结束配 1 声 go',
    JSON.stringify(mod.sfxLog) === JSON.stringify(['tick', 'tick', 'tick', 'go']),
    `sfx=${JSON.stringify(mod.sfxLog)}`,
  );
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}`);
process.exit(failed.length === 0 ? 0 : 1);
