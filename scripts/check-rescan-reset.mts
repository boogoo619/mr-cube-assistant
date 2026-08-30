/**
 * 重扫重置机制回归 —— 离线复现用户报告（真实 ScanFlow + FollowFlow + VirtualCubeView）。
 *
 * 用户报告：跟随指引复原到一半长按 ⟳ 重置重新扫描后——
 *   1. 扫第一个面时提示「这面扫过啦，翻另一边」（旧数据残留感）；
 *   2. 虚拟魔方亮起一些色块、另一些色块是灰色（贴纸渲染错位）。
 *
 * 驱动方式与 ControlPanelSystem.activate('rescan') 完全一致（followFlow.requestRescan），
 * 假时钟推进补间/定时器，检测由脚本直接写 detection 信号模拟相机。
 */
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Quaternion, Vector3 } from 'three';

const ROOT = resolve(import.meta.dirname, '..');
const TMP = resolve(ROOT, '.tmp');
mkdirSync(TMP, { recursive: true });

// ---- 假时钟 + window 定时器（必须在 bundle import 之前装好） ----------------
const sim = {
  now: 0,
  timers: [] as { at: number; fn: () => void }[],
};
(globalThis as Record<string, unknown>).window = {
  setTimeout(fn: () => void, ms?: number): number {
    sim.timers.push({ at: sim.now + (ms ?? 0) / 1000, fn });
    return sim.timers.length;
  },
  clearTimeout(): void {},
};

const entryPath = resolve(TMP, 'rescan-reset-entry.mjs');
const bundlePath = resolve(TMP, 'rescan-reset-bundle.mjs');

writeFileSync(
  entryPath,
  `export { ScanFlowSystem, scanFlow } from '${resolve(ROOT, 'src/systems/scan-flow-system.ts')}';
export { FollowFlowSystem, followFlow } from '${resolve(ROOT, 'src/systems/follow-flow-system.ts')}';
export { detection, scanCompleted, flowPhase, scannedFaces } from '${resolve(ROOT, 'src/app/state.ts')}';
export { cubeView, hintPanel } from '${resolve(ROOT, 'scripts/reset-stubs/cube-system.ts')}';
export { sfxLog } from '${resolve(ROOT, 'scripts/reset-stubs/sounds.ts')}';
`,
);

const isFlowImporter = (importer: string): boolean =>
  importer.includes('scan-flow-system') || importer.includes('follow-flow-system');

const redirect = (name: string, filter: RegExp, target: string) => ({
  name,
  setup(b: import('esbuild').PluginBuild): void {
    b.onResolve({ filter }, () => ({ path: target }));
  },
});

await build({
  entryPoints: [entryPath],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundlePath,
  logLevel: 'silent',
  plugins: [
    redirect('core-stub', /^@iwsdk\/core$/, resolve(ROOT, 'scripts/reset-stubs/core.ts')),
    {
      name: 'cube-stub',
      setup(b: import('esbuild').PluginBuild): void {
        b.onResolve({ filter: /^\.\/cube-system$/ }, (args) =>
          isFlowImporter(args.importer) ? { path: resolve(ROOT, 'scripts/reset-stubs/cube-system.ts') } : undefined,
        );
      },
    },
    {
      name: 'viewfinder-stub',
      setup(b: import('esbuild').PluginBuild): void {
        b.onResolve({ filter: /^\.\/viewfinder-system$/ }, (args) =>
          isFlowImporter(args.importer) ? { path: resolve(ROOT, 'scripts/reset-stubs/viewfinder.ts') } : undefined,
        );
      },
    },
    {
      name: 'sfx-stub',
      setup(b: import('esbuild').PluginBuild): void {
        b.onResolve({ filter: /^\.\.\/app\/sounds$/ }, (args) =>
          isFlowImporter(args.importer) ? { path: resolve(ROOT, 'scripts/reset-stubs/sounds.ts') } : undefined,
        );
      },
    },
  ],
});

// ---------------------------------------------------------------------------
// 驱动工具
// ---------------------------------------------------------------------------

const DT = 1 / 60;
let importCount = 0;

/* eslint-disable @typescript-eslint/no-explicit-any */
async function fresh(): Promise<any> {
  const mod = await import(pathToFileURL(bundlePath).href + `?run=${++importCount}`);
  mod.hintPanel.texts.length = 0;
  mod.sfxLog.length = 0;
  const scanSys = new mod.ScanFlowSystem();
  scanSys.init(); // begin() → scanning
  const followSys = new mod.FollowFlowSystem();
  followSys.init();
  return mod;
}

/** 一帧：到点定时器 → 魔方补间 → 跟随 → 扫描 → 微任务冲刷 */
async function frame(mod: any, dt: number): Promise<void> {
  sim.now += dt;
  const due = sim.timers.filter((t) => t.at <= sim.now);
  sim.timers = sim.timers.filter((t) => t.at > sim.now);
  for (const t of due) t.fn();
  mod.cubeView.update(dt);
  mod.followFlow?.update(dt);
  mod.scanFlow.update(dt, sim.now);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function run(mod: any, seconds: number): Promise<void> {
  const frames = Math.round(seconds / DT);
  for (let i = 0; i < frames; i++) await frame(mod, DT);
}

const faceOf = (color: string): string[] => Array(9).fill(color);

/** 相机看到稳定的一面（colors[4] 为中心色） */
const presentStable = (mod: any, color: string): void => {
  mod.detection.value = {
    ok: true,
    colors: faceOf(color),
    stable: true,
    stableColors: faceOf(color),
    seen: true,
    tooDark: false,
    tooSmall: false,
    gridBox: { cx: 160, cy: 120, w: 140, h: 140, angle: 0, pitch: 46 },
  };
};

// ---- 魔方几何断言工具 -------------------------------------------------------

const STEP = 0.0548 + 0.0016;

interface CubieLike {
  group: { position: { x: number; y: number; z: number } };
}

/** 偏离初始格位的块数（重扫后必须为 0：所有块都回家） */
function displacedCubies(mod: any, home: Map<object, [number, number, number]>): number {
  let n = 0;
  for (const c of (mod.cubeView as any).cubies.values() as Iterable<CubieLike>) {
    const h = home.get(c.group as object);
    if (!h) continue;
    const p = c.group.position;
    if (Math.abs(p.x - h[0]) > 1e-4 || Math.abs(p.y - h[1]) > 1e-4 || Math.abs(p.z - h[2]) > 1e-4) n++;
  }
  return n;
}

function snapshotHomes(mod: any): Map<object, [number, number, number]> {
  const homes = new Map<object, [number, number, number]>();
  for (const c of (mod.cubeView as any).cubies.values() as Iterable<CubieLike>) {
    const p = c.group.position;
    homes.set(c.group as object, [p.x, p.y, p.z]);
  }
  return homes;
}

const GRAY_HEX = '8d939e';

/** 物理朝向用户(+Z)一面的贴纸中，base 仍为灰色的数量（采集后应为 0） */
function grayFrontStickers(mod: any): number {
  const cv = mod.cubeView as any;
  cv.root.updateMatrixWorld(true);
  let gray = 0;
  const q = new Quaternion();
  const n = new Vector3();
  for (const st of cv.stickers as Iterable<{
    mesh: any;
    base: { getHexString(): string };
  }>) {
    st.mesh.getWorldQuaternion(q);
    n.set(0, 0, 1).applyQuaternion(q);
    if (n.z < 0.99) continue; // 只看物理朝向用户的贴纸
    if (st.base.getHexString() === GRAY_HEX) gray++;
  }
  return gray;
}

// ---------------------------------------------------------------------------
// 断言
// ---------------------------------------------------------------------------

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
// 场景 A（用户主诉完整链路）：跟随中长按重扫 → 扫第一个面
// ---------------------------------------------------------------------------

{
  const mod = await fresh();
  const homes = snapshotHomes(mod);

  // 跟随阶段：两步解，开场 3s 倒数后第一步转动进行中（1.5s 动画走到 ~0.6s）时用户长按重扫
  mod.scanCompleted.value = {
    cells: [],
    rg: 0,
    moves: [
      { face: 'R', turns: 1 },
      { face: 'U', turns: 1 },
    ],
  };
  await run(mod, 3.6);
  const hintAtReset = mod.hintPanel.texts.length;
  const sfxAtReset = mod.sfxLog.length;
  mod.followFlow.requestRescan(); // ← ControlPanelSystem.activate('rescan') 的同一路径

  await run(mod, 3.0); // 让在飞动画/回调全部落地

  check(
    'A1 重扫后所有块回到初始格位（无残留层转动）',
    displacedCubies(mod, homes) === 0,
    `偏离初始格位的块数 = ${displacedCubies(mod, homes)}`,
  );
  check(
    'A2 重扫后箭头隐藏',
    (mod.cubeView as any).arrow.visible === false,
    `arrow.visible = ${(mod.cubeView as any).arrow.visible}`,
  );
  const badDims = ((mod.cubeView as any).stickers as { dim: number }[]).filter((s) => s.dim !== 1).length;
  check('A3 重扫后无层高亮压暗残留', badDims === 0, `dim≠1 的贴纸数 = ${badDims}`);
  const staleMoveHints = mod.hintPanel.texts.slice(hintAtReset).filter((t: string) => t.includes('90°'));
  check('A4 重扫后提示不被旧跟随指令覆盖', staleMoveHints.length === 0, `重扫后出现的转动指令 = ${staleMoveHints.length}${staleMoveHints.length ? `：「${staleMoveHints[0]}」` : ''}`);
  check('A5 重扫后停留在扫描阶段', mod.flowPhase.value === 'scanning', `flowPhase = ${mod.flowPhase.value}`);

  // 用户举起魔方扫第一个面（白色面稳定入框 → 自动采集）
  presentStable(mod, 'white');
  await run(mod, 0.2);
  check('A6 第一个面正常采集', mod.scannedFaces.value === 1, `scannedFaces = ${mod.scannedFaces.value}`);
  check(
    'A9 采集瞬间物理正面 9 贴纸全部点亮（用户主诉 2：不再灰一块亮一块；须在示范翻滚启动前测量）',
    grayFrontStickers(mod) === 0,
    `正面灰色贴纸 = ${grayFrontStickers(mod)}/9`,
  );

  // 保持同一面不动（用户读提示/准备翻面），旧代码 650ms busy 解除后误报「这面扫过啦」
  await run(mod, 1.5);
  const dupAfterFirst = mod.hintPanel.texts.slice(hintAtReset).filter((t: string) => t.includes('这面扫过啦'));
  check(
    'A7 扫完第一面后保持不动不误报「这面扫过啦」（用户主诉 1）',
    dupAfterFirst.length === 0,
    dupAfterFirst.length ? `误报 ${dupAfterFirst.length} 次` : '无误报',
  );
  check(
    'A8 同期无错误音效（重复面提醒）',
    !mod.sfxLog.slice(sfxAtReset).includes('error'),
    `error 音 = ${mod.sfxLog.slice(sfxAtReset).filter((s: string) => s === 'error').length} 次`,
  );

  // 翻到下一个面（红）应继续正常采集 —— 防回归
  presentStable(mod, 'red');
  await run(mod, 0.3);
  check('A10 翻面后第二面继续正常采集', mod.scannedFaces.value === 2, `scannedFaces = ${mod.scannedFaces.value}`);
}

// ---------------------------------------------------------------------------
// 场景 B：手动模式 next() 转动进行中重扫 —— 旧回调链不得再发起转动
// ---------------------------------------------------------------------------

{
  const mod = await fresh();
  const homes = snapshotHomes(mod);
  mod.scanCompleted.value = {
    cells: [],
    rg: 0,
    moves: [
      { face: 'R', turns: 1 },
      { face: 'U', turns: 1 },
      { face: 'F', turns: 1 },
    ],
  };
  await run(mod, 5.2); // 自动模式播完第一步（开场 3s 倒数 + 1.5s 动画）
  mod.followFlow.setMode('manual');
  await run(mod, 3.5); // 手动循环进入 pause 段（cubeAt=pre, 空闲）
  const turnsAtReset = (mod.cubeView as any).__turnCount ?? 0;
  let counting = false;
  let turnsAfterReset = 0;
  const origTurn = (mod.cubeView as any).turnLayer.bind(mod.cubeView);
  (mod.cubeView as any).turnLayer = (...args: unknown[]): Promise<void> => {
    if (counting) turnsAfterReset++;
    return origTurn(...args);
  };
  mod.followFlow.next(); // 前置状态：正向播完再前进 → turnLayer 进行中
  await run(mod, 0.4);
  mod.followFlow.requestRescan();
  counting = true;
  await run(mod, 3.0);
  void turnsAtReset;
  check(
    'B1 手动 next 转动中重扫：旧回调链不再发起新转动',
    turnsAfterReset === 0,
    `重扫后新发起的转动 = ${turnsAfterReset} 次`,
  );
  check(
    'B2 手动 next 转动中重扫：块无残留位移',
    displacedCubies(mod, homes) === 0,
    `偏离初始格位的块数 = ${displacedCubies(mod, homes)}`,
  );
}

// ---------------------------------------------------------------------------
// 场景 C：最后一步转动进行中重扫 —— 不得触发庆祝（flowPhase 篡改 + 彩虹贴纸）
// ---------------------------------------------------------------------------

{
  const mod = await fresh();
  mod.scanCompleted.value = { cells: [], rg: 0, moves: [{ face: 'F', turns: 1 }] };
  await run(mod, 3.5); // 唯一一步转动进行中（开场 3s 倒数后动画走到 ~0.5s）
  mod.followFlow.requestRescan();
  await run(mod, 3.0);
  check(
    'C1 最后一步重扫后不进入庆祝',
    mod.flowPhase.value === 'scanning',
    `flowPhase = ${mod.flowPhase.value}`,
  );
  const cv = mod.cubeView;
  const zeroed =
    cv.root.rotation.x === 0 &&
    cv.root.rotation.y === 0 &&
    cv.root.rotation.z === 0 &&
    cv.tilt.position.lengthSq() === 0 &&
    cv.body.scale.x === 1 &&
    cv.body.scale.y === 1 &&
    cv.body.scale.z === 1;
  check(
    'C2 重扫后无庆祝舞动（dance 未启动、姿态归零）',
    !(cv as any).dance.active && zeroed,
    `dance.active = ${(cv as any).dance?.active}，rotation.y = ${cv.root.rotation.y}，tilt.position = (${cv.tilt.position.x}, ${cv.tilt.position.y}, ${cv.tilt.position.z})，body.scale = (${cv.body.scale.x}, ${cv.body.scale.y}, ${cv.body.scale.z})`,
  );
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}`);
process.exit(failed.length === 0 ? 0 : 1);
