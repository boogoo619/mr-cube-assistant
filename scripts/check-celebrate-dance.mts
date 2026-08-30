/**
 * 完成庆祝回归 —— 舞蹈驱动器（CubeDance）+ 多波次彩纸（CelebrationSystem）。
 *
 * 覆盖：
 *   A. 舞蹈数学：重拍/轻拍顶点与触地的位移、压扁/伸展、自转+扭摆精确值；跨拍连续无跳变
 *   B. 门控：未启动时 update 无副作用；setPaused 冻结舞姿、收起续跳
 *   C. 复位：stopCelebrate / hardReset / setAllGray 三路径均把三属性归零
 *   D. 颜色恒定：庆祝期间 54 张贴纸材质色与 base 完全一致（无彩虹循环）
 *   E. 彩纸波次：开场三连发踩 DANCE_BEAT、池 240 认领满、4s 循环波、
 *      离开 celebrating 后不再发波且粒子自然落尽归零
 */
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const TMP = resolve(ROOT, '.tmp');
mkdirSync(TMP, { recursive: true });

const entryPath = resolve(TMP, 'celebrate-dance-entry.mjs');
const bundlePath = resolve(TMP, 'celebrate-dance-bundle.mjs');

writeFileSync(
  entryPath,
  `export { VirtualCubeView } from '${resolve(ROOT, 'src/app/cube-view.ts')}';
export { CubeDance, DANCE_BEAT } from '${resolve(ROOT, 'src/app/cube-dance.ts')}';
export { CelebrationSystem } from '${resolve(ROOT, 'src/systems/celebration-system.ts')}';
export { flowPhase } from '${resolve(ROOT, 'src/app/state.ts')}';
export { sfxLog } from '${resolve(ROOT, 'scripts/follow-stubs/sounds.ts')}';
`,
);

const redirect = (name: string, filter: RegExp, target: string) => ({
  name,
  setup(b: import('esbuild').PluginBuild): void {
    b.onResolve({ filter }, () => ({ path: target }));
  },
});

const isCelebrationImporter = (importer: string): boolean => importer.includes('celebration-system');

await build({
  entryPoints: [entryPath],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundlePath,
  logLevel: 'silent',
  plugins: [
    // three 全量再导出 + signal/createSystem：驱动真实 VirtualCubeView 与 CelebrationSystem
    redirect('core-stub', /^@iwsdk\/core$/, resolve(ROOT, 'scripts/reset-stubs/core.ts')),
    {
      name: 'cube-stub',
      setup(b: import('esbuild').PluginBuild): void {
        b.onResolve({ filter: /^\.\/cube-system$/ }, (args) =>
          isCelebrationImporter(args.importer)
            ? { path: resolve(ROOT, 'scripts/follow-stubs/cube-system.ts') }
            : undefined,
        );
      },
    },
    {
      name: 'sfx-stub',
      setup(b: import('esbuild').PluginBuild): void {
        b.onResolve({ filter: /^\.\.\/app\/sounds$/ }, (args) =>
          isCelebrationImporter(args.importer)
            ? { path: resolve(ROOT, 'scripts/follow-stubs/sounds.ts') }
            : undefined,
        );
      },
    },
  ],
});

// ---------------------------------------------------------------------------
// 断言工具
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

let importCount = 0;
/* eslint-disable @typescript-eslint/no-explicit-any */
const fresh = async (): Promise<any> => import(pathToFileURL(bundlePath).href + `?run=${++importCount}`);

const near = (v: number, expect: number, tol: number): boolean => Math.abs(v - expect) <= tol;
const BEAT = 0.5;
const HOP_HIGH = 0.05;
const HOP_LOW = 0.022;
const SHIMMY = 0.014;
const SQUASH = 0.12;

/** 以 1/240s 步进推进 cv.update 到精确时刻 */
const advanceTo = (cv: any, seconds: number): void => {
  const dt = 1 / 240;
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) cv.update(dt);
};

const zeroedPose = (cv: any): boolean =>
  cv.root.rotation.x === 0 &&
  cv.root.rotation.y === 0 &&
  cv.root.rotation.z === 0 &&
  cv.tilt.position.lengthSq() === 0 &&
  cv.body.scale.x === 1 &&
  cv.body.scale.y === 1 &&
  cv.body.scale.z === 1;

const poseText = (cv: any): string =>
  `rot.y=${cv.root.rotation.y.toFixed(4)} tilt.pos=(${cv.tilt.position.x.toFixed(4)}, ${cv.tilt.position.y.toFixed(4)}, ${cv.tilt.position.z.toFixed(4)}) scale=(${cv.body.scale.x.toFixed(4)}, ${cv.body.scale.y.toFixed(4)}, ${cv.body.scale.z.toFixed(4)})`;

// ---------------------------------------------------------------------------
// A. 舞蹈数学
// ---------------------------------------------------------------------------
{
  const mod = await fresh();
  const cv = new mod.VirtualCubeView();

  // A1 重拍顶点（t=0.25，beat 0，u=0.5）
  cv.startCelebrate();
  advanceTo(cv, BEAT / 2);
  check(
    'A1 重拍顶点：跳高 + 伸展 + 碎步向左',
    near(cv.tilt.position.y, HOP_HIGH, 1e-4) &&
      near(cv.tilt.position.x, SHIMMY, 1e-4) &&
      near(cv.body.scale.y, 1 + SQUASH, 1e-4),
    poseText(cv),
  );

  // A2 触地（t=0.5，拍边界）：位移归零 + 压扁 + xz 反向补偿
  advanceTo(cv, BEAT / 2);
  check(
    'A2 触地：位移归零 + 压扁 0.88 + xz≈1.066',
    near(cv.tilt.position.y, 0, 1e-4) &&
      near(cv.tilt.position.x, 0, 1e-4) &&
      near(cv.body.scale.y, 1 - SQUASH, 1e-4) &&
      near(cv.body.scale.x, 1 / Math.sqrt(1 - SQUASH), 1e-4),
    poseText(cv),
  );

  // A3 轻拍顶点（t=0.75，beat 1）：低跳 + 碎步向右
  advanceTo(cv, BEAT / 2);
  check(
    'A3 轻拍顶点：低跳 + 碎步向右（强弱拍交替）',
    near(cv.tilt.position.y, HOP_LOW, 1e-4) && near(cv.tilt.position.x, -SHIMMY, 1e-4),
    poseText(cv),
  );

  // A4 自转：t=6s 恰好一圈（扭摆项 sin(12π)=0）
  advanceTo(cv, 6 - BEAT * 1.5);
  check('A4 展示自转 6s/圈：t=6 时 rotation.y≈2π', near(cv.root.rotation.y, Math.PI * 2, 1e-6), `rot.y=${cv.root.rotation.y.toFixed(6)}`);
}

// A5 连续性：3s @60fps 逐帧差分无跳变
{
  const mod = await fresh();
  const cv = new mod.VirtualCubeView();
  cv.startCelebrate();
  const dt = 1 / 60;
  let maxDPos = 0;
  let maxDScale = 0;
  let maxDRot = 0;
  let prev = { y: cv.tilt.position.y, sy: cv.body.scale.y, ry: cv.root.rotation.y };
  for (let i = 0; i < 180; i++) {
    cv.update(dt);
    maxDPos = Math.max(maxDPos, Math.abs(cv.tilt.position.y - prev.y));
    maxDScale = Math.max(maxDScale, Math.abs(cv.body.scale.y - prev.sy));
    maxDRot = Math.max(maxDRot, Math.abs(cv.root.rotation.y - prev.ry));
    prev = { y: cv.tilt.position.y, sy: cv.body.scale.y, ry: cv.root.rotation.y };
  }
  check(
    'A5 跨拍连续无跳变（帧间增量在导数上界内）',
    maxDPos < 0.007 && maxDScale < 0.03 && maxDRot < 0.07,
    `maxΔpos=${maxDPos.toFixed(4)} maxΔscale=${maxDScale.toFixed(4)} maxΔrot=${maxDRot.toFixed(4)}`,
  );
}

// ---------------------------------------------------------------------------
// B. 门控
// ---------------------------------------------------------------------------
{
  const mod = await fresh();
  const cv = new mod.VirtualCubeView();

  // B0 未启动时 update 无副作用
  advanceTo(cv, 1);
  check('B0 未 startCelebrate 时 update 不写姿态', zeroedPose(cv), poseText(cv));

  // B1 冻结/续跳
  cv.startCelebrate();
  advanceTo(cv, 0.25);
  const frozenY = cv.tilt.position.y;
  const frozenR = cv.root.rotation.y;
  cv.setPaused(true);
  advanceTo(cv, 0.5);
  const stillY = cv.tilt.position.y;
  const stillR = cv.root.rotation.y;
  cv.setPaused(false);
  advanceTo(cv, 0.25);
  check(
    'B1 setPaused 冻结舞姿、收起续跳',
    near(stillY, frozenY, 1e-9) && near(stillR, frozenR, 1e-9) && Math.abs(cv.tilt.position.y - stillY) > 1e-3,
    `冻结中 Δy=${Math.abs(stillY - frozenY).toExponential(1)} Δrot=${Math.abs(stillR - frozenR).toExponential(1)}，恢复后 y=${cv.tilt.position.y.toFixed(4)}`,
  );
}

// ---------------------------------------------------------------------------
// C. 复位三路径
// ---------------------------------------------------------------------------
{
  const mod = await fresh();
  const run3s = (cv: any): void => {
    cv.startCelebrate();
    advanceTo(cv, 3);
  };

  const cv1 = new mod.VirtualCubeView();
  run3s(cv1);
  cv1.stopCelebrate();
  const c1 = zeroedPose(cv1);

  const cv2 = new mod.VirtualCubeView();
  run3s(cv2);
  cv2.hardReset();
  const c2 = zeroedPose(cv2);

  const cv3 = new mod.VirtualCubeView();
  run3s(cv3);
  cv3.setAllGray();
  const c3 = zeroedPose(cv3);

  check('C1 stopCelebrate 归零', c1, poseText(cv1));
  check('C2 hardReset 归零', c2, poseText(cv2));
  check('C3 setAllGray 归零', c3, poseText(cv3));
}

// ---------------------------------------------------------------------------
// D. 颜色恒定：庆祝期间无任何贴纸颜色写入
// ---------------------------------------------------------------------------
{
  const mod = await fresh();
  const cv = new mod.VirtualCubeView();
  const colors = ['white', 'red', 'green', 'yellow', 'orange', 'blue'];
  for (let i = 0; i < 54; i++) cv.setStickerColor(i, colors[i % 6]);
  const stickers = (cv as any).stickers;
  const before = stickers.map((st: any) => st.material.color.getHexString());

  cv.startCelebrate();
  advanceTo(cv, 3);
  const sameDuring = stickers.every((st: any, i: number) => st.material.color.getHexString() === before[i]);
  cv.stopCelebrate();
  const sameAfter = stickers.every((st: any, i: number) => st.material.color.getHexString() === before[i]);
  check(
    'D1 庆祝期间及结束后 54 张贴纸颜色与采集色完全一致（无彩虹循环）',
    sameDuring && sameAfter,
    `庆祝中一致=${sameDuring}，结束后一致=${sameAfter}`,
  );
}

// ---------------------------------------------------------------------------
// E. 彩纸波次（真实 CelebrationSystem + follow 桩）
// ---------------------------------------------------------------------------
{
  const mod = await fresh();
  const sys = new mod.CelebrationSystem();
  (sys as any).world = { createTransformEntity: () => ({}) };
  sys.init();

  const dt = 1 / 120;
  const popsAt = (seconds: number): number => {
    const n = Math.round(seconds / dt);
    for (let i = 0; i < n; i++) sys.update(dt);
    return mod.sfxLog.filter((s: string) => s === 'pop').length;
  };

  mod.flowPhase.value = 'celebrating';
  const mesh = (sys as any).mesh;

  // E1 开场三连发踩节拍：0 / 0.5 / 1.0
  const p1 = popsAt(0.05);
  const p2 = popsAt(0.45);
  const p3 = popsAt(0.55);
  check(
    'E1 开场三连发踩 DANCE_BEAT（pop 时刻 0/0.5/1.0）',
    p1 === 1 && p2 === 2 && p3 === 3,
    `pop 数：t≈0→${p1}，t≈0.5→${p2}，t≈1.05→${p3}`,
  );

  // E2 三波后池认领满（3×80=240）且波次共存（最早波未死）
  const alive = (sys as any).particles.filter((p: any) => p.life > 0).length;
  check('E2 三波后粒子池认领满 240（死亡槽位认领、多波共存）', alive === 240 && mesh.count === 240, `alive=${alive} mesh.count=${mesh.count}`);

  // E3 循环波：上一波后 4s（第 3 波 t≈1.0 → 第 4 波 t≈5.0）
  const beforeLoop = mod.sfxLog.filter((s: string) => s === 'pop').length;
  popsAt(3.85); // t≈4.9，未到 5.0 不应发波
  const notEarly = mod.sfxLog.filter((s: string) => s === 'pop').length;
  const p4 = popsAt(0.2); // t≈5.1 → 第 4 波
  check('E3 之后每 4s 循环一波（第 4 波 t≈5.0）', notEarly === beforeLoop && p4 === 4, `t≈4.9 时 pop=${notEarly}，t≈5.1 时 pop=${p4}`);

  // E4 离开 celebrating：不再发波，粒子落尽后归零
  mod.flowPhase.value = 'scanning';
  const popsBeforeFade = mod.sfxLog.length;
  for (let i = 0; i < Math.round(5 / dt); i++) sys.update(dt);
  check(
    'E4 离开庆祝后不再发波、粒子自然落尽归零',
    mod.sfxLog.length === popsBeforeFade && mesh.count === 0 && (sys as any).active === false,
    `新增 pop=${mod.sfxLog.length - popsBeforeFade}，mesh.count=${mesh.count}，active=${(sys as any).active}`,
  );
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}`);
process.exit(failed.length === 0 ? 0 : 1);
