/**
 * 步骤演示视觉强化回归 —— 整体倾斜（tilt 层）+ 箭头双单元（180° 双平行箭头）。
 *
 * 覆盖：
 *   A. stepTiltOf 纯映射表（面字母 → 呈现系欧拉角，与 rg 无关）
 *   B. 24 rg × 6 面几何验证：倾斜后目标面法向朝用户(z≥sin30°)、箭头贴面、魔方中心不动
 *   C. 倾斜与层转动正交：tilt 不改变 cubie 的格位/吸附结果
 *   D. tween 行为：到位时长、setPaused 冻结/续走、重入连续无跳变
 *   E. hardReset 归零
 *   F. 箭头：turns=2 双单元并排、turns=1/3 单单元、环半径大于魔方轮廓、锥头方向
 *   G. FollowFlow 集成：showStep 预倾斜、步进换面、庆祝/重扫归零
 */
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Euler, Quaternion, Vector3 } from 'three';

const ROOT = resolve(import.meta.dirname, '..');
const TMP = resolve(ROOT, '.tmp');
mkdirSync(TMP, { recursive: true });

const entryPath = resolve(TMP, 'step-tilt-entry.mjs');
const bundlePath = resolve(TMP, 'step-tilt-bundle.mjs');

writeFileSync(
  entryPath,
  `export { stepTiltOf, STEP_TILT_RAD, STEP_TILT_DURATION } from '${resolve(ROOT, 'src/lib/follow/step-tilt.ts')}';
export { VirtualCubeView, CUBE_EXTENT } from '${resolve(ROOT, 'src/app/cube-view.ts')}';
export { FACE_FRAME } from '${resolve(ROOT, 'src/lib/cube/model.ts')}';
export { FollowFlowSystem, followFlow } from '${resolve(ROOT, 'src/systems/follow-flow-system.ts')}';
export { scanCompleted } from '${resolve(ROOT, 'src/app/state.ts')}';
export { sim, cubeView as flowCubeView } from '${resolve(ROOT, 'scripts/follow-stubs/cube-system.ts')}';
export { sfxLog } from '${resolve(ROOT, 'scripts/follow-stubs/sounds.ts')}';
`,
);

const redirect = (name: string, filter: RegExp, target: string) => ({
  name,
  setup(b: import('esbuild').PluginBuild): void {
    b.onResolve({ filter }, () => ({ path: target }));
  },
});

const isFlowImporter = (importer: string): boolean => importer.includes('follow-flow-system');

await build({
  entryPoints: [entryPath],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundlePath,
  logLevel: 'silent',
  plugins: [
    // three 全量再导出 + signal/createSystem：驱动真实 VirtualCubeView 与 FollowFlowSystem
    redirect('core-stub', /^@iwsdk\/core$/, resolve(ROOT, 'scripts/reset-stubs/core.ts')),
    {
      name: 'cube-stub',
      setup(b: import('esbuild').PluginBuild): void {
        b.onResolve({ filter: /^\.\/cube-system$/ }, (args) =>
          isFlowImporter(args.importer)
            ? { path: resolve(ROOT, 'scripts/follow-stubs/cube-system.ts') }
            : undefined,
        );
      },
    },
    {
      name: 'sfx-stub',
      setup(b: import('esbuild').PluginBuild): void {
        b.onResolve({ filter: /^\.\.\/app\/sounds$/ }, (args) =>
          isFlowImporter(args.importer)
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

const DT = 1 / 60;
let importCount = 0;
/* eslint-disable @typescript-eslint/no-explicit-any */
const fresh = async (): Promise<any> => import(pathToFileURL(bundlePath).href + `?run=${++importCount}`);

const IDENTITY = new Quaternion();
const qOf = (x: number, y: number): Quaternion => new Quaternion().setFromEuler(new Euler(x, y, 0));
const FACES = ['U', 'R', 'F', 'D', 'L', 'B'] as const;
type Face = (typeof FACES)[number];

const move = (face: Face, turns: 1 | 2 | 3): { face: Face; turns: 1 | 2 | 3 } => ({ face, turns });

// ---------------------------------------------------------------------------
// A. 纯映射表
// ---------------------------------------------------------------------------

{
  const mod = await fresh();
  const expect: Record<string, [number, number]> = {
    R: [0, -mod.STEP_TILT_RAD],
    L: [0, mod.STEP_TILT_RAD],
    U: [mod.STEP_TILT_RAD, 0],
    D: [-mod.STEP_TILT_RAD, 0],
    F: [0, 0],
    B: [0, 0],
  };
  let bad = '';
  for (const f of FACES) {
    const t = mod.stepTiltOf(move(f, 1));
    const [ex, ey] = expect[f];
    if (Math.abs(t.x - ex) > 1e-6 || Math.abs(t.y - ey) > 1e-6) bad += `${f} `;
  }
  const n = mod.stepTiltOf(null);
  if (Math.abs(n.x) > 1e-9 || Math.abs(n.y) > 1e-9) bad += 'null ';
  check('A1 stepTiltOf 映射表（R/L=∓yaw20°、U/D=±pitch20°、F/B/null 归零）', bad === '', bad ? `错误面：${bad}` : '7 项全部正确');
}

// ---------------------------------------------------------------------------
// B. 24 rg × 6 面几何验证
// ---------------------------------------------------------------------------

{
  const mod = await fresh();
  const cv = new mod.VirtualCubeView();
  const n = new Vector3();
  const nt = new Vector3();
  const aw = new Vector3();
  const bw = new Vector3();
  let failFace = 0;
  let failArrow = 0;
  let failCenter = 0;
  const first: string[] = [];
  const sinTilt = Math.sin(mod.STEP_TILT_RAD);
  const frameOf = (f: string): readonly number[] => mod.FACE_FRAME[f].n;

  for (let rg = 0; rg < 24; rg++) {
    for (const face of FACES) {
      cv.hardReset();
      cv.setOrientation(rg, false);
      cv.setArrow(move(face, 1), rg, true);
      cv.setStepTilt(move(face, 1), false);
      cv.root.updateMatrixWorld(true);

      const fr = frameOf(face);
      n.set(fr[0], fr[1], fr[2]);
      nt.copy(n).applyQuaternion(cv.tilt.quaternion);

      let ok = true;
      if (face === 'F' || face === 'B') {
        ok = cv.tilt.quaternion.angleTo(IDENTITY) < 1e-6; // F/B 不旋转（产品要求）
      } else {
        ok = nt.z >= sinTilt - 1e-6; // 目标面法向转向用户
      }
      if (!ok) {
        failFace++;
        if (first.length < 3) first.push(`rg${rg}/${face}→z=${nt.z.toFixed(3)}`);
      }

      // 箭头组原点仍贴在（倾斜后的）目标面法向上
      cv.arrow.getWorldPosition(aw).sub(cv.body.getWorldPosition(bw)).normalize();
      if (aw.dot(nt) < 0.999) failArrow++;

      // 倾斜绕魔方中心：body 世界位置不动
      if (bw.length() > 1e-6) failCenter++;
    }
  }
  check('B1 24 rg × 6 面：R/L/U/D 倾斜后法向朝用户、F/B 恒不转', failFace === 0, failFace ? `${failFace} 处错误，如 ${first.join('、')}` : '144 组合全部正确');
  check('B2 箭头贴目标面且随倾斜旋转', failArrow === 0, `${failArrow} 处偏离`);
  check('B3 倾斜不移动魔方中心', failCenter === 0, `${failCenter} 处偏移`);
}

// ---------------------------------------------------------------------------
// C. 倾斜与层转动正交（body 局部格位与 tilt 无关）
// ---------------------------------------------------------------------------

{
  const mod = await fresh();
  const cvA = new mod.VirtualCubeView();
  const cvB = new mod.VirtualCubeView();
  cvA.setStepTilt(move('R', 1), false); // 全程保持倾斜

  const seq = [move('R', 1), move('U', 2), move('F', 3)];
  const pump = async (cv: any, m: any, rg: number, dur: number): Promise<void> => {
    const p = cv.turnLayer(m, rg, dur);
    for (let i = 0; i < 90; i++) {
      cv.update(DT);
      await Promise.resolve();
      await Promise.resolve();
    }
    await p;
  };
  for (const m of seq) {
    await pump(cvA, m, 5, 0.12);
    await pump(cvB, m, 5, 0.12);
  }

  let diff = 0;
  const total = (cv: any): number => {
    let n = 0;
    for (const c of cv.cubies.values()) n++;
    return n;
  };
  const countA = total(cvA);
  for (const [key, ca] of cvA.cubies.entries()) {
    const cb = cvB.cubies.get(key);
    if (!cb) {
      diff++;
      continue;
    }
    const pa = ca.group.position;
    const pb = cb.group.position;
    if (
      Math.abs(pa.x - pb.x) > 1e-6 ||
      Math.abs(pa.y - pb.y) > 1e-6 ||
      Math.abs(pa.z - pb.z) > 1e-6 ||
      ca.grid[0] !== cb.grid[0] ||
      ca.grid[1] !== cb.grid[1] ||
      ca.grid[2] !== cb.grid[2]
    )
      diff++;
  }
  check(
    'C1 倾斜不改变层转动结果（格位/吸附一致）',
    diff === 0 && countA === 26,
    `${countA} 块中 ${diff} 块不一致`,
  );
}

// ---------------------------------------------------------------------------
// D. tween 行为
// ---------------------------------------------------------------------------

{
  const mod = await fresh();
  const cv = new mod.VirtualCubeView();

  // 到位时长
  cv.setStepTilt(move('R', 1));
  for (let i = 0; i < 30; i++) cv.update(DT); // 0.5s > 0.4s
  const d1 = cv.tilt.quaternion.angleTo(qOf(0, -mod.STEP_TILT_RAD));
  check('D1 倾斜补间 0.4s 到位（yaw −20°）', d1 < 1e-3, `到位角差 = ${d1.toExponential(1)} rad`);

  // setPaused 冻结 / 恢复续走
  cv.setPaused(true);
  const frozenAt = cv.tilt.quaternion.clone();
  cv.setStepTilt(move('L', 1));
  for (let i = 0; i < 30; i++) cv.update(DT);
  const d2 = cv.tilt.quaternion.angleTo(frozenAt);
  check('D2 面板冻结时倾斜补间冻结', d2 < 1e-6, `冻结期间角差 = ${d2.toExponential(1)} rad`);
  cv.setPaused(false);
  for (let i = 0; i < 40; i++) cv.update(DT);
  const d3 = cv.tilt.quaternion.angleTo(qOf(0, mod.STEP_TILT_RAD));
  check('D3 恢复后续走到新目标', d3 < 1e-3, `到位角差 = ${d3.toExponential(1)} rad`);

  // 重入连续性：在飞时切换目标无跳变
  cv.setStepTilt(move('R', 1), false);
  cv.setStepTilt(move('U', 1));
  for (let i = 0; i < 12; i++) cv.update(DT); // 走到约一半
  const mid = cv.tilt.quaternion.clone();
  cv.setStepTilt(move('D', 1)); // 重入
  const d4 = cv.tilt.quaternion.angleTo(mid);
  check('D4 在飞切换目标角度连续（add 立即 onUpdate(0) 写当前值）', d4 < 1e-6, `切换瞬间角差 = ${d4.toExponential(1)} rad`);
  for (let i = 0; i < 40; i++) cv.update(DT);
  const d5 = cv.tilt.quaternion.angleTo(qOf(-mod.STEP_TILT_RAD, 0));
  check('D5 重入后继续走到新目标', d5 < 1e-3, `到位角差 = ${d5.toExponential(1)} rad`);
}

// ---------------------------------------------------------------------------
// E. hardReset 归零
// ---------------------------------------------------------------------------

{
  const mod = await fresh();
  const cv = new mod.VirtualCubeView();
  cv.setStepTilt(move('R', 1), false);
  cv.hardReset();
  const d = cv.tilt.quaternion.angleTo(IDENTITY);
  check('E1 hardReset 后倾斜归零', d < 1e-6, `角差 = ${d.toExponential(1)} rad`);
}

// ---------------------------------------------------------------------------
// F. 箭头双单元与尺寸
// ---------------------------------------------------------------------------

{
  const mod = await fresh();
  const cv = new mod.VirtualCubeView();
  const units = cv.arrowUnits as { group: any }[];

  cv.setArrow(move('F', 2), 0, true);
  const [u0, u1] = units.map((u) => u.group);
  const coaxial =
    Math.abs(u0.position.x) < 1e-9 &&
    Math.abs(u0.position.y) < 1e-9 &&
    Math.abs(u1.position.x) < 1e-9 &&
    Math.abs(u1.position.y) < 1e-9;
  const gapOk =
    Math.abs(Math.abs(u0.position.z) - Math.abs(u1.position.z)) < 1e-9 &&
    Math.sign(u0.position.z) !== Math.sign(u1.position.z) &&
    Math.abs(u0.position.z) > 0.005;
  const scaleOk =
    Math.abs(u0.scale.x - 0.85) < 1e-9 && Math.abs(u1.scale.x - 0.85 * 1.2) < 1e-9 && u0.position.z < 0 && u1.position.z > 0;
  check(
    'F1 180°（turns=2）双箭头共轴：近环 0.85 / 远环 1.2 倍',
    u0.visible && u1.visible && coaxial && gapOk && scaleOk,
    `轴向 offset=±${Math.abs(u0.position.z).toFixed(3)}m, 近=${u0.scale.x.toFixed(2)} 远=${u1.scale.x.toFixed(2)}`,
  );

  cv.setArrow(move('F', 1), 0, true);
  check(
    'F2 90°（turns=1/3）单箭头居中（轴向无偏移）',
    u0.visible &&
      !u1.visible &&
      Math.abs(u0.position.x) < 1e-9 &&
      Math.abs(u0.position.z) < 1e-9 &&
      Math.abs(u0.scale.x - 1) < 1e-9,
    `u0.visible=${u0.visible}, u1.visible=${u1.visible}`,
  );

  // 环半径必须大于魔方半边长 → 背面弧段露出轮廓外
  const torusR = units[0].group.children[0].geometry.parameters.radius as number;
  check('F3 箭头环半径大于魔方半边长（背面可见）', torusR >= mod.CUBE_EXTENT, `R=${torusR.toFixed(3)} ≥ E=${mod.CUBE_EXTENT.toFixed(3)}`);

  // 离面间隙（用户要求"再远一点"）
  const gapLen = cv.arrow.position.length() - mod.CUBE_EXTENT;
  check('F4 箭头离面间隙 4~6cm', gapLen >= 0.04 && gapLen <= 0.06, `间隙 = ${(gapLen * 100).toFixed(1)}cm`);

  // 锥头方向：CW 在 θ=0（x>0），CCW 在 θ=arc（cos3.4<0）
  cv.setArrow(move('F', 1), 0, true);
  const coneCW = units[0].group.children[1];
  const cwX = coneCW.position.x;
  cv.setArrow(move('F', 3), 0, true);
  const ccwX = units[0].group.children[1].position.x;
  check('F5 锥头位置随顺/逆时针对调', cwX > 0 && ccwX < 0, `CW x=${cwX.toFixed(3)}, CCW x=${ccwX.toFixed(3)}`);
}

// ---------------------------------------------------------------------------
// G. FollowFlow 集成（follow-stubs 桩 + 假时钟）
// ---------------------------------------------------------------------------

async function freshFlow(): Promise<{ mod: any; flow: any }> {
  const mod = await fresh();
  mod.sim.reset();
  mod.sfxLog.length = 0;
  const sys = new mod.FollowFlowSystem();
  sys.init();
  return { mod, flow: mod.followFlow };
}

async function runFlow(mod: any, flow: any, seconds: number): Promise<void> {
  const frames = Math.round(seconds / DT);
  for (let i = 0; i < frames; i++) {
    mod.sim.advance(DT);
    await Promise.resolve();
    await Promise.resolve();
    flow.update(DT);
  }
}

{
  const { mod, flow } = await freshFlow();
  mod.scanCompleted.value = { cells: [], rg: 0, moves: [move('R', 1), move('U', 1)] };
  check('G1 开场（倒数期间）即预倾斜第一步的面', mod.sim.tiltCalls[0]?.face === 'R', `tiltCalls[0] = ${mod.sim.tiltCalls[0]?.face}`);

  await runFlow(mod, flow, 10); // 3s 倒数 + 4s/步 × 2 + 庆祝
  const facesSeen = mod.sim.tiltCalls.map((c: any) => c.face);
  check('G2 步进切换倾斜面', facesSeen.includes('U'), `序列 = [${facesSeen.join(',')}]`);
  check('G3 完成庆祝后倾斜归零', facesSeen[facesSeen.length - 1] === null, `末项 = ${facesSeen[facesSeen.length - 1]}`);
}

{
  const { mod, flow } = await freshFlow();
  mod.scanCompleted.value = { cells: [], rg: 0, moves: [move('F', 1), move('R', 1)] };
  await runFlow(mod, flow, 3.6); // 第一步转动进行中
  flow.requestRescan();
  const facesSeen = mod.sim.tiltCalls.map((c: any) => c.face);
  check('G4 转动中重扫后倾斜归零', facesSeen[facesSeen.length - 1] === null, `序列 = [${facesSeen.join(',')}]`);
  // 注：重扫后 flowPhase→scanning 由 ScanFlow.begin() 驱动，见 check-rescan-reset.mts
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}`);
process.exit(failed.length === 0 ? 0 : 1);
