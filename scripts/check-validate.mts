/**
 * 校验算法独立体检：
 * 1) 真实可还原状态必须全部通过 validateState + standardFrameRotation；
 * 2) 模拟"逐面镜像/逐面旋转 90°"的采集映射错误，看会命中哪条失败原因；
 * 3) 非标准配色（对面关系不同/手性镜像）的中心判定。
 */
import {
  type Cell,
  type Color,
  type CubeState,
  type Vec3,
  FACE_LETTERS,
  STICKER_SLOTS,
  applyMoveToState,
  cloneState,
  faceletIndex,
  moveSequenceToState,
  randomScramble,
  slotIndexOf,
  solvedState,
  validateState,
} from '../src/lib/cube/model.ts';
import { standardFrameRotation } from '../src/lib/cube/scan-path.ts';

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, extra = ''): void => {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    fail++;
    console.log(`  ❌ ${name}${extra ? ` — ${extra}` : ''}`);
  }
};

// ---------------------------------------------------------------- 1. 真实状态
console.log('1) 打乱状态全部应通过（100 次种子打乱）');
{
  let allOk = true;
  let firstBad = '';
  for (let s = 0; s < 100; s++) {
    let rngState = s * 2654435761 + 12345;
    const rng = (): number => {
      rngState = (rngState * 1103515245 + 12345) & 0x7fffffff;
      return rngState / 0x7fffffff;
    };
    const moves = randomScramble(25, rng);
    const state = moveSequenceToState(solvedState(), moves);
    const v = validateState(state);
    const rg = standardFrameRotation(state);
    if (!v.ok || rg === undefined) {
      allOk = false;
      firstBad ||= `seed=${s} reason=${v.reason ?? '-'} rg=${rg ?? '-'}`;
      break;
    }
  }
  check('100 次随机打乱全部通过', allOk, firstBad);
}
{
  // 单步/两步/三步转动后也应通过
  let allOk = true;
  outer: for (const f of FACE_LETTERS) {
    for (const t of [1, 2, 3] as const) {
      const st = applyMoveToState(cloneState(solvedState()), { face: f, turns: t });
      const v = validateState(st);
      if (!v.ok) {
        allOk = false;
        console.log(`    单转 ${f}${t} 失败: ${v.reason}`);
        break outer;
      }
    }
  }
  check('全部 18 种单转通过', allOk);
}

// ------------------------------------------- 2. 模拟采集映射错误（镜像/旋转）
const mirrorPoint = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];

/** 整体镜像（左右翻）：模拟每面读取都被左右翻转后的拼装状态 */
const mirrorState = (state: CubeState): Cell[] => {
  const out = new Array<Cell>(54).fill(null);
  for (const s of STICKER_SLOTS) {
    const dst = slotIndexOf(mirrorPoint(s.pos), mirrorPoint(s.normal));
    if (dst === undefined) throw new Error('mirror slot missing');
    out[dst] = state[s.index];
  }
  return out;
};

/** 把每个面的 3×3 各自顺时针旋转 k 次（模拟单面映射转了 90°·k） */
const rotateFaces = (state: CubeState, k: number): Cell[] => {
  const out = state.slice();
  const times = ((k % 4) + 4) % 4;
  for (const face of FACE_LETTERS) {
    let g: Cell[][] = [0, 1, 2].map((r) => [0, 1, 2].map((c) => state[faceletIndex(face, r, c)]));
    for (let t = 0; t < times; t++) {
      // 顺时针：new[r][c] = old[2-c][r]
      g = [0, 1, 2].map((r) => [0, 1, 2].map((c) => g[2 - c][r]));
    }
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[faceletIndex(face, r, c)] = g[r][c];
  }
  return out;
};

console.log('2) 采集映射错误时的报错画像');
{
  let seed = 987654321;
  const rng = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const moves = randomScramble(25, rng);
  const good = moveSequenceToState(solvedState(), moves);
  check('基准打乱状态本身通过', validateState(good).ok);

  const m = mirrorState(good);
  const vm = validateState(m);
  const rgm = standardFrameRotation(m);
  console.log(
    `    左右镜像拼装 → ok=${vm.ok} reason=${vm.reason ?? '-'} suspect=${vm.suspectFace ?? '-'} rg=${
      rgm === undefined ? 'undefined' : 'found'
    }`,
  );

  for (const k of [1, 2, 3]) {
    const st = rotateFaces(good, k);
    const v = validateState(st);
    const rg = standardFrameRotation(st);
    console.log(
      `    每面旋转 ${k * 90}° → ok=${v.ok} reason=${v.reason ?? '-'} suspect=${v.suspectFace ?? '-'} rg=${
        rg === undefined ? 'undefined' : 'found'
      }`,
    );
  }
}

// ------------------------------------------------- 3. 非标准配色的中心判定
console.log('3) 配色方案与中心判定');
{
  // 标准状态：中心 U白 R红 F绿 D黄 L橙 B蓝
  const solved = solvedState();
  check('标准配色 rg 可解', standardFrameRotation(solved) !== undefined);

  // 日式配色：白对蓝（把 B 与 D 的中心+整面颜色互换 = 不可还原布局的对照样本）
  // 构造方式：把标准状态整体旋转到不同朝向 —— 中心相对关系不变，rg 应总能找到
  const { applyRotationToState } = await import('../src/lib/cube/model.ts');
  let allFound = true;
  for (let r = 0; r < 24; r++) {
    const st = applyRotationToState(solved, r);
    if (standardFrameRotation(st) === undefined) allFound = false;
  }
  check('标准配色任意整体朝向 rg 都可解', allFound);

  // 真正的非标准配色：交换红/橙两个中心所代表的整面（对面关系仍合法但手性镜像）
  const mirrored = new Array<Cell>(54).fill(null);
  for (const s of STICKER_SLOTS) {
    let color: Color = solved[s.index];
    if (color === 'red') color = 'orange';
    else if (color === 'orange') color = 'red';
    mirrored[s.index] = color;
  }
  const vMir = validateState(mirrored);
  const rgMir = standardFrameRotation(mirrored);
  console.log(
    `    红橙互换（镜像配色）→ validate ok=${vMir.ok} reason=${vMir.reason ?? '-'} rg=${
      rgMir === undefined ? 'undefined' : 'found'
    }`,
  );
}

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
