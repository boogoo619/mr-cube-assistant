/**
 * 采集管线自洽性体检：
 * 模拟"用户按引导路径翻滚魔方、相机逐面读取"，将读数经
 * SCAN_ORIENTATIONS + captureMappingOf + writeCapture 拼装，
 * 必须还原出与真实状态完全一致的 54 贴纸。
 * 这隔离了检测器/用户行为，只验证 scan-path 的几何映射是否自洽。
 */
import {
  type Cell,
  STICKER_SLOTS,
  rotateVec,
  randomScramble,
  moveSequenceToState,
  solvedState,
} from '../src/lib/cube/model.ts';
import {
  SCAN_ORIENTATIONS,
  captureMappingOf,
  writeCapture,
} from '../src/lib/cube/scan-path.ts';

let seed = 20260829;
const rng = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

// 构造一个真实状态（相当于用户手中的魔方在"局部坐标系"里的真值）
const truth = moveSequenceToState(solvedState(), randomScramble(25, rng));

let failures = 0;
for (let trial = 0; trial < 200; trial++) {
  // 每次试验换一个不同的真实状态
  const st = moveSequenceToState(solvedState(), randomScramble(20, rng));
  const assembled: (Cell | null)[] = new Array(54).fill(null);

  for (let step = 0; step < 6; step++) {
    const o = SCAN_ORIENTATIONS[step];
    const mapping = captureMappingOf(o);
    // 用户站在 +Z 朝 -Z 看；o 为局部→世界旋转。
    // 可见面：局部法向 n 满足 o·n = +Z；图像上=世界+Y、右=世界+X。
    // 读数 colors[r*3+c]（行优先，自图像左上）：
    //   世界坐标 o·p 的 y 分量定行（+1→r0、-1→r2），x 分量定列（-1→c0、+1→c2）
    const colors: (Cell | null)[] = new Array(9).fill(null);
    for (const s of STICKER_SLOTS) {
      const wn = rotateVec(o, s.normal);
      if (wn[0] !== 0 || wn[1] !== 0 || wn[2] !== 1) continue;
      const wp = rotateVec(o, s.pos);
      const r = 1 - wp[1];
      const c = wp[0] + 1;
      colors[r * 3 + c] = st[s.index];
    }
    if (colors.some((x) => x === null)) {
      console.log(`❌ 试验${trial} 步${step}: 可见面读数不完整`);
      failures++;
      break;
    }
    writeCapture(assembled, mapping, colors as never);
  }

  if (assembled.some((x, i) => x !== st[i])) {
    if (failures === 0) {
      console.log(`❌ 试验${trial}: 拼装结果与真值不一致`);
      const diff = assembled
        .map((x, i) => (x !== st[i] ? `${i}:${st[i]}→${x}` : null))
        .filter(Boolean)
        .slice(0, 8)
        .join(' ');
      console.log(`   差异槽位示例: ${diff}`);
    }
    failures++;
  }
}

// 附：打印六个步骤各自扫的是局部哪个面、图像上/右对应的局部轴
console.log('\n扫描路径各步映射（局部轴 → 图像方向）:');
for (let step = 0; step < 6; step++) {
  const m = captureMappingOf(SCAN_ORIENTATIONS[step]);
  const v = (x: readonly number[]): string =>
    `(${x.join(',')})`;
  console.log(
    `  step${step}: 面法向=${v(m.faceNormal)} 图上=${v(m.upAxis)} 图右=${v(m.rightAxis)}`,
  );
}

console.log(
  failures === 0
    ? `\n✅ 200 次模拟采集拼装全部与真值一致（scan-path 映射自洽）`
    : `\n❌ ${failures} 次失败`,
);
process.exit(failures === 0 ? 0 : 1);
