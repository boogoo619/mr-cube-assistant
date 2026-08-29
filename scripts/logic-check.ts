/**
 * 纯逻辑交叉验证（node 运行；用 esbuild 打包后执行）：
 *   1. 旋转群 / 置换表自洽
 *   2. 转动表与 cubejs 官方实现逐面贴互证
 *   3. 扫描路径 / 采集映射 / 基准朝向推导闭环
 *   4. 校验器对各种损坏的检出率
 *   5. 检测器在合成图像上的表现（含红橙区分、小倾角）
 *   6. 指令方向的几何验证（U左 D右 R上 L下）
 */

import { createRequire } from 'node:module';
import {
  applyMoveToState,
  applyRotationToState,
  cloneState,
  composeRotations,
  conjugateMoves,
  countBackMoves,
  invertRotation,
  isSolved,
  moveSequenceToState,
  moveToString,
  parseMoveString,
  randomScramble,
  rotateVec,
  solvedState,
  toKociembaString,
  validateState,
  STICKER_SLOTS,
  FACE_FRAME,
  slotIndexOf,
} from '../src/lib/cube/model';
import {
  SCAN_ORIENTATIONS,
  captureMappingOf,
  facingAxisOf,
  standardFrameRotation,
} from '../src/lib/cube/scan-path';
import { debugFacePipeline, detectFace } from '../src/lib/vision/lattice-detector';
import { moveInstruction } from '../src/lib/follow/instructions';

const require = createRequire(import.meta.url);
const Cube = require('cubejs');

let failures = 0;
const check = (cond: boolean, label: string) => {
  if (cond) {
    console.log(`  ✓ ${label}`);
  } else {
    failures++;
    console.error(`  ✗ ${label}`);
  }
};

console.log('== 1. 旋转群 ==');
{
  check(SCAN_ORIENTATIONS.length === 6, '扫描路径 6 步');
  const expectedFacing = [
    [0, 0, 1],
    [0, 1, 0],
    [0, 0, -1],
    [0, -1, 0],
    [-1, 0, 0],
    [1, 0, 0],
  ];
  for (let i = 0; i < 6; i++) {
    const f = facingAxisOf(SCAN_ORIENTATIONS[i]);
    check(
      f[0] === expectedFacing[i][0] &&
        f[1] === expectedFacing[i][1] &&
        f[2] === expectedFacing[i][2],
      `步骤 ${i} 朝向用户的面 = [${expectedFacing[i]}]`,
    );
  }
  for (let r = 0; r < 24; r++) {
    if (composeRotations(r, invertRotation(r)) !== 0) {
      check(false, `旋转 ${r} 逆不成立`);
      break;
    }
  }
  check(true, '24 个旋转的逆自洽');
}

console.log('== 2. 转动表与 cubejs 互证（随机打乱 × 30）==');
{
  let rngState = 42;
  const rng = () => {
    rngState = (rngState * 1103515245 + 12345) % 2147483648;
    return rngState / 2147483648;
  };
  let allOk = true;
  for (let trial = 0; trial < 30; trial++) {
    const scramble = randomScramble(20, rng);
    const mine = moveSequenceToState(solvedState(), scramble);
    const theirs = new Cube().move(moveToString(scramble)).asString();
    if (toKociembaString(mine) !== theirs) {
      allOk = false;
      console.error(`    trial ${trial}: ${moveToString(scramble)}`);
      console.error(`    mine   ${toKociembaString(mine)}`);
      console.error(`    theirs ${theirs}`);
      break;
    }
    if (!validateState(mine).ok) {
      allOk = false;
      console.error(`    trial ${trial}: valid state rejected by validator`);
      break;
    }
  }
  check(allOk, '30 次随机打乱：面贴串与 cubejs 完全一致且校验通过');
}

console.log('== 3. 求解闭环（含 24 朝向择优，× 8）==');
{
  Cube.initSolver();
  let solved = 0;
  let maxLen = 0;
  let maxBack = 0;
  for (let trial = 0; trial < 8; trial++) {
    const scramble = randomScramble(25);
    const state = moveSequenceToState(solvedState(), scramble);
    // 手写择优（与 solver-core 相同逻辑）
    let best: { moves: ReturnType<typeof parseMoveString>; back: number } | null = null;
    for (let rho = 0; rho < 24; rho++) {
      const rotated = applyRotationToState(state, rho);
      const sol = Cube.fromString(toKociembaString(rotated)).solve(22);
      const moves = conjugateMoves(parseMoveString(sol), rho);
      const checkState = cloneState(state);
      for (const m of moves) applyMoveToState(checkState, m);
      if (!isSolved(checkState)) {
        check(false, `trial ${trial} rho ${rho}: 共轭解不复原！`);
        break;
      }
      const back = countBackMoves(moves);
      if (!best || back < best.back || (back === best.back && moves.length < best.moves.length)) {
        best = { moves, back };
      }
    }
    if (!best) break;
    const finalState = moveSequenceToState(state, best.moves);
    if (isSolved(finalState)) {
      solved++;
      maxLen = Math.max(maxLen, best.moves.length);
      maxBack = Math.max(maxBack, best.back);
    }
  }
  check(solved === 8, `8/8 随机状态解后复原（最长 ${maxLen} 步）`);
  console.log(`    最优解 B 面步数峰值: ${maxBack}（设计目标：压到最少）`);
}

console.log('== 4. 扫描闭环模拟（随机起始持法 × 20）==');
{
  let rngState = 7;
  const rng = () => {
    rngState = (rngState * 1103515245 + 12345) % 2147483648;
    return rngState / 2147483648;
  };
  let okCount = 0;
  for (let trial = 0; trial < 20; trial++) {
    // 真实状态（标准坐标系）
    const trueState = moveSequenceToState(solvedState(), randomScramble(20, rng));
    // 用户起始持法 q0（首面任意）：应用坐标系里的状态 = 真实状态随持法换位
    const q0 = Math.floor(rng() * 24);
    const appState = applyRotationToState(trueState, q0);
    // 逐面采集：朝向 o 时用户朝向相机的面在应用坐标系里就是 facingAxisOf(o)
    const collected = new Array(54).fill(null);
    for (const o of SCAN_ORIENTATIONS) {
      const mapping = captureMappingOf(o);
      const n = mapping.faceNormal;
      for (let i = 0; i < 9; i++) {
        collected[mapping.slotIndices[i]] = appState[
          slotIndexOf(STICKER_SLOTS[mapping.slotIndices[i]].pos, n)
        ]!;
      }
    }
    // 基准朝向推导 + 转回标准系
    const rg = standardFrameRotation(collected);
    if (rg === undefined) {
      check(false, `trial ${trial}: 标准朝向推导失败`);
      continue;
    }
    const standard = applyRotationToState(collected, rg);
    let same = true;
    for (let i = 0; i < 54; i++) {
      if (standard[i] !== trueState[i]) {
        same = false;
        break;
      }
    }
    if (same && validateState(standard).ok) okCount++;
    else check(false, `trial ${trial}: 标准系状态与真实不一致`);
  }
  check(okCount === 20, '20/20 随机持法扫描闭环还原出真实状态');
}

console.log('== 5. 校验器对损坏的检出 ==');
{
  let rngState5 = 1234;
  const rng5 = () => {
    rngState5 = (rngState5 * 1103515245 + 12345) % 2147483648;
    return rngState5 / 2147483648;
  };
  const state = moveSequenceToState(solvedState(), randomScramble(20, rng5));
  check(validateState(state).ok, '打乱状态通过校验');
  // 单贴纸换色 → 颜色计数破坏
  const s1 = cloneState(state);
  s1[0] = s1[0] === 'white' ? 'yellow' : 'white';
  check(!validateState(s1).ok, '单贴纸换色被检出');
  // 交换两枚不同色的角贴纸 → 块组合破坏
  const s2 = cloneState(state);
  let i1 = -1;
  let i2 = -1;
  for (let a = 0; a < 54 && i2 < 0; a++) {
    for (let b = a + 1; b < 54; b++) {
      if (s2[a] !== s2[b] && s2[a] !== null && s2[b] !== null) {
        i1 = a;
        i2 = b;
        break;
      }
    }
  }
  const tmp = s2[i1];
  s2[i1] = s2[i2];
  s2[i2] = tmp;
  check(!validateState(s2).ok, '交换角贴纸被检出');
  // 整面旋转 90°（贴纸排布歪）→ 大概率非法
  const s3 = cloneState(state);
  const faceSlots = STICKER_SLOTS.filter((s) => s.face === 'U').map((s) => s.index);
  const rotatedFace = [
    faceSlots[6], faceSlots[3], faceSlots[0],
    faceSlots[7], faceSlots[4], faceSlots[1],
    faceSlots[8], faceSlots[5], faceSlots[2],
  ];
  rotatedFace.forEach((target, i) => {
    s3[target] = state[faceSlots[i]];
  });
  check(!validateState(s3).ok, '单面贴纸整体旋转被检出（大概率非法）');
}

console.log('== 6. 合成图像检测（点阵检测器）==');
{
  const makeImage = (
    colors: string[],
    opts: {
      tilt?: number;
      noise?: number;
      size?: number;
      clutter?: boolean;
      finger?: boolean;
      offX?: number;
      offY?: number;
      cast?: [number, number, number];
      junk?: boolean;
      dim?: number;
      bgNoise?: number;
      sparse?: boolean;
    } = {},
  ): { pd: { width: number; height: number; data: Uint8ClampedArray }; expect: string[] } => {
    const W = 320;
    const H = 240;
    const data = new Uint8ClampedArray(W * H * 4);
    const box = opts.size ?? 150;
    const cx = W / 2 + (opts.offX ?? 0);
    const cy = H / 2 + (opts.offY ?? 0);
    const tilt = opts.tilt ?? 0;
    const noise = opts.noise ?? 0.06;
    const rgbOf: Record<string, [number, number, number]> = {
      w: [235, 240, 245],
      r: [200, 30, 40],
      o: [245, 130, 30],
      y: [240, 220, 60],
      g: [40, 190, 70],
      b: [35, 90, 220],
    };
    // 杂色背景块（模拟家具/衣物，v1 方案的死穴）
    const clutterRects: { x0: number; y0: number; x1: number; y1: number; c: [number, number, number] }[] = [];
    if (opts.clutter) {
      clutterRects.push(
        { x0: 4, y0: 6, x1: 64, y1: 46, c: rgbOf.r },
        { x0: W - 70, y0: 14, x1: W - 8, y1: 58, c: rgbOf.b },
        { x0: 10, y0: H - 60, x1: 58, y1: H - 10, c: rgbOf.g },
        { x0: W - 66, y0: H - 56, x1: W - 10, y1: H - 8, c: rgbOf.o },
        { x0: 96, y0: 4, x1: 138, y1: 26, c: rgbOf.y },
      );
    }
    const cos = Math.cos(tilt);
    const sin = Math.sin(tilt);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const bi = (y * W + x) * 4;
        let color: [number, number, number] = [70, 70, 75]; // 中性背景
        if (opts.bgNoise) {
          const bgn = 1 + (Math.random() - 0.5) * 2 * opts.bgNoise;
          color = [70 * bgn, 70 * bgn, 75 * bgn];
        }
        let inCube = false;
        const dx = x - cx;
        const dy = y - cy;
        const u = dx * cos + dy * sin;
        const v = -dx * sin + dy * cos;
        if (Math.abs(u) <= box / 2 && Math.abs(v) <= box / 2) {
          const col = Math.min(2, Math.max(0, Math.floor((u + box / 2) / (box / 3))));
          const row = Math.min(2, Math.max(0, Math.floor((v + box / 2) / (box / 3))));
          const base = rgbOf[colors[row * 3 + col]];
          const j = 1 + (Math.random() - 0.5) * 2 * noise;
          const inGap =
            Math.abs(((u + box / 2) % (box / 3)) - box / 6) > box / 3 * 0.42 ||
            Math.abs(((v + box / 2) % (box / 3)) - box / 6) > box / 3 * 0.42;
          color = inGap ? [25, 25, 28] : [base[0] * j, base[1] * j, base[2] * j];
          inCube = true;
        }
        if (!inCube) {
          for (const r of clutterRects) {
            if (x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1) {
              color = r.c;
              break;
            }
          }
        }
        // 手指遮挡：竖条肤色带（覆盖一列贴纸左缘 ~35%）
        if (opts.finger && !inCube) void 0;
        if (opts.finger) {
          const fx0 = cx - box / 2 - 12;
          const fx1 = cx - box / 2 + box / 3 * 0.35;
          const fy0 = cy - box / 2 - 16;
          const fy1 = cy + box / 2 + 16;
          if (x >= fx0 && x <= fx1 && y >= fy0 && y <= fy1) {
            color = [208, 164, 126];
          }
        }
        let junkColor: [number, number, number] | null = null;
        if (opts.sparse && !inCube) {
          // 稀疏大块陷阱：若干中等偏大的彩色块散布远处（真机上它们会
          // 拼出"铺满屏幕的巨无霸假格子"，靠占格率门槛出局）
          const blobs = [
            { x: 24, y: 30, s: 26, c: rgbOf.r },
            { x: 288, y: 44, s: 24, c: rgbOf.b },
            { x: 40, y: 196, s: 25, c: rgbOf.g },
            { x: 276, y: 188, s: 27, c: rgbOf.o },
            { x: 160, y: 18, s: 23, c: rgbOf.y },
            { x: 154, y: 216, s: 25, c: rgbOf.r },
            { x: 84, y: 112, s: 22, c: rgbOf.b },
            { x: 236, y: 118, s: 24, c: rgbOf.g },
          ];
          for (const b of blobs) {
            if (Math.abs(x - b.x) <= b.s / 2 && Math.abs(y - b.y) <= b.s / 2) {
              junkColor = b.c;
              break;
            }
          }
        }
        if (opts.junk && !inCube) {
          // 确定性伪随机杂物块（网格化摆放，尺寸随机，含比贴纸更大的）
          const jx = Math.floor(x / 24);
          const jy = Math.floor(y / 24);
          const h1 = (jx * 73856093) ^ (jy * 19349663);
          const active = ((h1 >>> 3) % 100) < 34;
          const w = ((h1 >>> 7) % 18) + 4;
          const hh = ((h1 >>> 11) % 18) + 4;
          const lx = (jx * 24) + ((h1 >>> 13) % (24 - 4));
          const ly = (jy * 24) + ((h1 >>> 17) % (24 - 4));
          const palette: [number, number, number][] = [
            [200, 30, 40], [35, 90, 220], [40, 190, 70], [245, 130, 30],
            [240, 220, 60], [180, 60, 90], [90, 60, 160], [230, 230, 235],
          ];
          if (active && x >= lx && x < lx + w && y >= ly && y < ly + hh) {
            junkColor = palette[(h1 >>> 19) % palette.length];
          }
        }
        let rr = junkColor ? junkColor[0] : color[0];
        let gg2 = junkColor ? junkColor[1] : color[1];
        let bb = junkColor ? junkColor[2] : color[2];
        const cast = opts.cast;
        if (cast) {
          rr *= cast[0];
          gg2 *= cast[1];
          bb *= cast[2];
        }
        const dim = opts.dim ?? 1;
        data[bi] = rr * dim;
        data[bi + 1] = gg2 * dim;
        data[bi + 2] = bb * dim;
        data[bi + 3] = 255;
      }
    }
    return { pd: { width: W, height: H, data }, expect: colors };
  };
  const letterOf: Record<string, string> = {
    w: 'white',
    r: 'red',
    o: 'orange',
    y: 'yellow',
    g: 'green',
    b: 'blue',
  };
  const run = (name: string, r: ReturnType<typeof detectFace>, expect: string[]): void => {
    const got = r.colors.map((x) => x ?? '?').join(',');
    const want = expect.map((k) => letterOf[k]).join(',');
    check(
      r.ok && got === want,
      `${name}: ${got === want ? '颜色全对' : `得到 ${got} 期望 ${want}`}`,
    );
  };
  const cases: {
    name: string;
    colors: string[];
    tilt?: number;
    size?: number;
    noise?: number;
    clutter?: boolean;
    finger?: boolean;
    offX?: number;
    offY?: number;
    cast?: [number, number, number];
    junk?: boolean;
    dim?: number;
    bgNoise?: number;
    sparse?: boolean;
  }[] = [
    {
      name: '标准打乱面（含红橙黄绿蓝白）',
      colors: ['r', 'w', 'g', 'y', 'o', 'b', 'w', 'g', 'r'],
    },
    { name: '全白面', colors: ['w', 'w', 'w', 'w', 'w', 'w', 'w', 'w', 'w'] },
    {
      name: '倾斜 8°',
      colors: ['g', 'y', 'b', 'r', 'g', 'o', 'w', 'y', 'r'],
      tilt: 0.14,
    },
    {
      name: '手臂距离小尺寸（15% 画宽）',
      colors: ['o', 'b', 'w', 'g', 'r', 'y', 'b', 'w', 'g'],
      size: 48,
    },
    {
      name: '小尺寸 + 杂色背景（v1 死穴）',
      colors: ['r', 'y', 'g', 'w', 'b', 'o', 'g', 'r', 'y'],
      size: 60,
      clutter: true,
    },
    {
      name: '倾斜 15° + 杂色背景',
      colors: ['b', 'g', 'y', 'o', 'w', 'r', 'y', 'b', 'g'],
      tilt: 0.26,
      size: 78,
      clutter: true,
    },
    {
      name: '手指遮挡左列边缘',
      colors: ['w', 'r', 'b', 'g', 'y', 'o', 'r', 'g', 'w'],
      size: 96,
      finger: true,
    },
    {
      name: '强噪声 12%',
      colors: ['y', 'o', 'w', 'b', 'g', 'r', 'o', 'y', 'b'],
      noise: 0.12,
      size: 84,
    },
    {
      name: '画面偏置（不在中心）',
      colors: ['g', 'b', 'r', 'y', 'w', 'g', 'b', 'o', 'y'],
      size: 72,
      offX: -70,
      offY: -46,
      clutter: true,
    },
    {
      name: '暖光色偏 1.28/0.72（白≠黄关键考题）',
      colors: ['w', 'y', 'w', 'y', 'w', 'y', 'g', 'r', 'b'],
      size: 90,
      cast: [1.28, 1.0, 0.72],
      clutter: true,
    },
    {
      name: '冷光色偏 0.75/1.3',
      colors: ['w', 'y', 'o', 'g', 'w', 'b', 'r', 'w', 'y'],
      size: 90,
      cast: [0.75, 1.0, 1.3],
      clutter: true,
    },
    {
      name: '重度杂物背景（模拟真机 块100+，本轮核心用例）',
      colors: ['r', 'w', 'g', 'y', 'o', 'b', 'w', 'g', 'r'],
      size: 78,
      junk: true,
    },
    {
      name: '重度杂物 + 小尺寸 + 倾斜',
      colors: ['g', 'y', 'r', 'b', 'w', 'o', 'y', 'r', 'g'],
      size: 62,
      junk: true,
      tilt: 0.2,
    },
    {
      name: '白面 + 自动曝光压暗 0.55（AE 场景）',
      colors: ['w', 'y', 'w', 'w', 'w', 'y', 'w', 'w', 'w'],
      size: 96,
      dim: 0.55,
    },
    {
      name: '杂物 + 压暗 + 暖色偏（复合恶劣）',
      colors: ['o', 'w', 'b', 'g', 'y', 'r', 'b', 'w', 'g'],
      size: 84,
      junk: true,
      dim: 0.6,
      cast: [1.2, 1.0, 0.8],
    },
    {
      name: '背景传感器噪声 18%（锁住"暗部增益放进噪点"回归）',
      colors: ['y', 'g', 'r', 'w', 'b', 'o', 'g', 'y', 'w'],
      size: 80,
      bgNoise: 0.18,
      junk: true,
    },
    {
      name: '稀疏大块陷阱 + 拿远小魔方（锁住"铺满屏幕假格子"回归）',
      colors: ['w', 'r', 'g', 'b', 'y', 'o', 'r', 'g', 'w'],
      size: 54,
      sparse: true,
    },
    {
      name: '稀疏大块 + 杂物 + 拿远',
      colors: ['g', 'o', 'w', 'r', 'b', 'y', 'w', 'g', 'r'],
      size: 56,
      sparse: true,
      junk: true,
    },
  ];
  for (const c of cases) {
    const { pd, expect } = makeImage(c.colors, {
      tilt: c.tilt,
      size: c.size,
      noise: c.noise,
      clutter: c.clutter,
      finger: c.finger,
      offX: c.offX,
      offY: c.offY,
      cast: c.cast,
      junk: c.junk,
      dim: c.dim,
      bgNoise: c.bgNoise,
      sparse: c.sparse,
    });
    const dr = detectFace(pd);
    // 区域诊断（IWDBG=name:x0,y0,x1,y1）：打印该用例图像的分类 ASCII 图
    const reg = process.env.IWDBG?.split(':');
    if (reg && reg[0] === c.name) {
      const head = debugFacePipeline(pd);
      const [x0, y0, x1, y1] = reg[1].split(',').map(Number);
      console.log(
        `  [gridBox] cx=${dr.gridBox?.cx.toFixed(1)} cy=${dr.gridBox?.cy.toFixed(1)} pitch=${dr.gridBox?.pitch.toFixed(1)} angle=${dr.gridBox?.angle.toFixed(2)} fill=${dr.fillRatio.toFixed(2)}`,
      );
      console.log(`  [cells] ${dr.colors.map((x) => x ?? '?').join(',')}`);
      console.log(`  [conf] ${dr.cellConfidence.map((x) => x.toFixed(2)).join(',')}`);
      const CH = '.WROYGB';
      console.log(`  [region] ${c.name} cls（${x0},${y0}）-（${x1},${y1}）`);
      for (let y = y0; y <= y1; y++) {
        let row = '';
        for (let x = x0; x <= x1; x++) row += CH[head.cls[y * pd.width + x] + 1];
        console.log(`  ${String(y).padStart(3)} ${row}`);
      }
    }
    run(c.name, dr, expect);
  }
  // 时序先验：同图二次调用应更快命中（冒烟）
  const { pd, expect } = makeImage(['r', 'w', 'g', 'y', 'o', 'b', 'w', 'g', 'r'], {
    size: 60,
    clutter: true,
  });
  const first = detectFace(pd);
  const second = detectFace(pd, first.gridBox ? { cx: first.gridBox.cx, cy: first.gridBox.cy, pitch: first.gridBox.pitch } : null);
  run('时序先验复检', second, expect);
}

console.log('== 7. 指令方向几何验证 ==');
{
  // F 面顶行/底行/左列/右列贴纸在各转动后的去向
  const fTop = STICKER_SLOTS.find((s) => s.face === 'F' && s.row === 0 && s.col === 1)!;
  const fBottom = STICKER_SLOTS.find((s) => s.face === 'F' && s.row === 2 && s.col === 1)!;
  const fLeft = STICKER_SLOTS.find((s) => s.face === 'F' && s.row === 1 && s.col === 0)!;
  const fRight = STICKER_SLOTS.find((s) => s.face === 'F' && s.row === 1 && s.col === 2)!;
  const where = (slotIdx: number, move: { face: 'U' | 'D' | 'L' | 'R'; turns: 1 }) => {
    const state = solvedState();
    const color = state[slotIdx];
    const after = cloneState(state);
    applyMoveToState(after, move);
    return STICKER_SLOTS[after.findIndex((c, i) => c === color && STICKER_SLOTS[i].normal === FACE_FRAME[move.face === 'U' ? 'L' : move.face === 'D' ? 'R' : move.face === 'R' ? 'U' : 'D'].n)]?.normal;
  };
  check(
    where(fTop.index, { face: 'U', turns: 1 }) === FACE_FRAME.L.n,
    'U 顺 → F 顶行去 L（"向左转"正确）',
  );
  check(
    where(fBottom.index, { face: 'D', turns: 1 }) === FACE_FRAME.R.n,
    'D 顺 → F 底行去 R（"向右转"正确）',
  );
  check(
    where(fRight.index, { face: 'R', turns: 1 }) === FACE_FRAME.U.n,
    'R 顺 → F 右列去 U（"向上转"正确）',
  );
  check(
    where(fLeft.index, { face: 'L', turns: 1 }) === FACE_FRAME.D.n,
    'L 顺 → F 左列去 D（"向下转"正确）',
  );
  check(
    moveInstruction({ face: 'R', turns: 1 }).includes('向上'),
    'R 指令文案为"向上转"',
  );
}

console.log(failures === 0 ? '\n全部通过 ✅' : `\n${failures} 项失败 ❌`);
process.exit(failures === 0 ? 0 : 1);
