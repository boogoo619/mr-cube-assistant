/**
 * 真机照片验证（node 运行，esbuild 打包后执行）：
 *   npx esbuild scripts/photo-check.ts --bundle --platform=node --format=esm \
 *     --outfile=.tmp/photo-check.mjs && node .tmp/photo-check.mjs
 *
 * verification-images/*.jpg → sips 中心裁切 4:3 → 缩放 320×240 BMP → 解码
 * → detectFace，完整复现取景器系统的检测输入管线（相机流 4:3 →
 * drawImage 到 320×240 → getImageData）。
 *
 * 期望色盘来自视觉模型读图（见 verification-images/README.md），
 * 与检测读出允许整体旋转 0/90/180/270°（手持滚转角任意）。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debugFacePipeline, detectFace } from '../src/lib/vision/lattice-detector';
import type { PixelData } from '../src/lib/vision/lattice-detector';

const IMG_DIR = join(process.cwd(), 'verification-images');
const TMP_DIR = join(process.cwd(), '.tmp', 'photos');

/** 视觉模型读图的期望九宫格（行优先），仅作对照参考，允许 1 格误差 */
const EXPECTED: Record<string, string[]> = {
  'quest-01.jpg': ['yellow', 'green', 'blue', 'green', 'red', 'red', 'yellow', 'red', 'white'],
  'quest-02.jpg': ['blue', 'red', 'white', 'green', 'red', 'red', 'yellow', 'green', 'yellow'],
  'quest-03.jpg': ['white', 'blue', 'blue', 'yellow', 'orange', 'orange', 'red', 'orange', 'orange'],
};

function sipsInt(file: string, key: string): number {
  const out = execFileSync('sips', ['-g', key, file], { encoding: 'utf8' });
  const m = out.match(new RegExp(`${key}:\\s*(\\d+)`));
  if (!m) throw new Error(`sips 未返回 ${key}: ${out}`);
  return Number(m[1]);
}

/** 解码 24/32bpp BMP（含底朝上与顶朝下两种行序）为 RGBA PixelData */
function decodeBmp(buf: Buffer): PixelData {
  if (buf.readUInt16LE(0) !== 0x4d42) throw new Error('不是 BMP 文件');
  const dataOffset = buf.readUInt32LE(10);
  const width = buf.readInt32LE(18);
  const hRaw = buf.readInt32LE(22);
  const bpp = buf.readUInt16LE(28);
  if (bpp !== 24 && bpp !== 32) throw new Error(`不支持的 BMP 位深 ${bpp}`);
  const height = Math.abs(hRaw);
  const bytesPP = bpp / 8;
  const rowSize = Math.ceil((width * bpp) / 32) * 4;
  const bottomUp = hRaw > 0;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcY = bottomUp ? height - 1 - y : y;
    for (let x = 0; x < width; x++) {
      const s = dataOffset + srcY * rowSize + x * bytesPP;
      const d = (y * width + x) * 4;
      data[d] = buf[s + 2];
      data[d + 1] = buf[s + 1];
      data[d + 2] = buf[s];
      data[d + 3] = 255;
    }
  }
  return { data, width, height };
}

/** 照片 → 与取景器一致的 320×240 RGBA */
function loadDetectFrame(src: string, name: string): PixelData {
  const w0 = sipsInt(src, 'pixelWidth');
  const h0 = sipsInt(src, 'pixelHeight');
  let cw = w0;
  let ch = h0;
  if (w0 * 3 > h0 * 4) cw = Math.round((h0 * 4) / 3);
  else ch = Math.round((w0 * 3) / 4);
  const cropPath = join(TMP_DIR, `${name}-crop.jpg`);
  const bmpPath = join(TMP_DIR, `${name}.bmp`);
  execFileSync('sips', ['-c', String(ch), String(cw), src, '--out', cropPath], { stdio: 'pipe' });
  execFileSync('sips', ['-z', '240', '320', cropPath, '--out', bmpPath, '-s', 'format', 'bmp'], {
    stdio: 'pipe',
  });
  return decodeBmp(readFileSync(bmpPath));
}

function rotateGrid(g: string[]): string[] {
  const out = new Array<string>(9);
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3; i++) {
      out[i * 3 + (2 - j)] = g[j * 3 + i];
    }
  }
  return out;
}

// ---- 诊断输出（PHOTO_DEBUG=1）---------------------------------------------

const DEBUG = process.env.PHOTO_DEBUG === '1';

const CLASS_RGB: [number, number, number][] = [
  [220, 40, 40], // red
  [240, 150, 30], // orange
  [235, 220, 60], // yellow
  [60, 180, 70], // green
  [50, 90, 220], // blue
  [235, 235, 235], // white
];

function writeBmp24(path: string, w: number, h: number, get: (x: number, y: number) => [number, number, number]): void {
  const rowSize = (w * 3 + 3) & ~3;
  const buf = Buffer.alloc(54 + rowSize * h);
  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(54 + rowSize * h, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(w, 18);
  buf.writeInt32LE(h, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(rowSize * h, 34);
  for (let y = 0; y < h; y++) {
    const srcY = h - 1 - y; // 底朝上行序
    for (let x = 0; x < w; x++) {
      const [r, g, b] = get(x, srcY);
      const o = 54 + y * rowSize + x * 3;
      buf[o] = b;
      buf[o + 1] = g;
      buf[o + 2] = r;
    }
  }
  writeFileSync(path, buf);
}

function drawRect(
  img: [number, number, number][],
  W: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  c: [number, number, number],
): void {
  for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) {
    for (const y of [Math.max(0, y0), Math.min(img.length / W - 1, y1)]) {
      if (y >= 0) img[y * W + x] = c;
    }
  }
  for (let y = Math.max(0, y0); y <= Math.min(img.length / W - 1, y1); y++) {
    for (const x of [Math.max(0, x0), Math.min(W - 1, x1)]) {
      if (x >= 0) img[y * W + x] = c;
    }
  }
}

function dumpDebug(name: string, pd: PixelData, dr: ReturnType<typeof detectFace>): void {
  const head = debugFacePipeline(pd);
  console.log(
    `  [dbg] 灰世界增益 r=${head.gains[0].toFixed(2)} g=${head.gains[1].toFixed(2)} b=${head.gains[2].toFixed(2)}  连通域=${head.all.length}  过滤后=${head.comps.length}  池=${head.pool.length}  种子=${head.seeds.length}`,
  );
  // ① 分类图（2×）：每个像素画分类色，未分类画深灰
  const S = 2;
  const cw = pd.width * S;
  const ch = pd.height * S;
  writeBmp24(join(TMP_DIR, `${name}-cls.bmp`), cw, ch, (x, y) => {
    const id = head.cls[(y >> 1) * pd.width + (x >> 1)];
    return id >= 0 ? CLASS_RGB[id] : [24, 24, 24];
  });
  // ② 叠加图（2× 灰度帧）：灰=全部过滤后块 青=候选池 红=种子 黄=检出格
  const poolSet = new Set(head.pool);
  const seedSet = new Set(head.seeds);
  const img: [number, number, number][] = new Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const pi = ((y >> 1) * pd.width + (x >> 1)) * 4;
      const v = Math.round(
        0.299 * pd.data[pi] + 0.587 * pd.data[pi + 1] + 0.114 * pd.data[pi + 2],
      );
      img[y * cw + x] = [v, v, v];
    }
  }
  for (const c of head.comps) {
    drawRect(img, cw, c.minX * S, c.minY * S, (c.maxX + 1) * S - 1, (c.maxY + 1) * S - 1, [110, 110, 110]);
  }
  for (const c of head.pool) {
    drawRect(img, cw, c.minX * S, c.minY * S, (c.maxX + 1) * S - 1, (c.maxY + 1) * S - 1, [0, 255, 255]);
  }
  for (const c of head.seeds) {
    drawRect(img, cw, c.minX * S - 2, c.minY * S - 2, (c.maxX + 1) * S + 1, (c.maxY + 1) * S + 1, [255, 60, 60]);
  }
  if (dr.gridBox) {
    const g = dr.gridBox;
    const ux = Math.cos(g.angle);
    const uy = Math.sin(g.angle);
    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < 3; i++) {
        const cxp = g.cx + ((i - 1) * g.pitch) * ux - ((j - 1) * g.pitch) * uy;
        const cyp = g.cy + ((i - 1) * g.pitch) * uy + ((j - 1) * g.pitch) * ux;
        const r = Math.round(g.pitch * 0.42 * S);
        drawRect(img, cw, Math.round(cxp * S - r), Math.round(cyp * S - r), Math.round(cxp * S + r), Math.round(cyp * S + r), [255, 255, 0]);
      }
    }
  }
  writeBmp24(join(TMP_DIR, `${name}-ov.bmp`), cw, ch, (x, y) => img[y * cw + x]);
  for (const f of [`${name}-cls.bmp`, `${name}-ov.bmp`]) {
    execFileSync('sips', ['-s', 'format', 'png', join(TMP_DIR, f), '--out', join(TMP_DIR, f.replace('.bmp', '.png'))], { stdio: 'pipe' });
  }
  // ③ 候选块清单（前 18 大）
  const top = head.comps.slice(0, 18);
  for (const c of top) {
    const w = c.maxX - c.minX + 1;
    const h = c.maxY - c.minY + 1;
    const tag = [poolSet.has(c) ? '池' : '', seedSet.has(c) ? '种' : ''].join('') || '·';
    console.log(
      `    ${tag} area=${String(c.area).padStart(4)} ${String(w).padStart(3)}×${String(h).padStart(3)} @(${Math.round(c.cx)},${Math.round(c.cy)}) fill=${(c.area / (w * h)).toFixed(2)}`,
    );
  }
}

function matchExpected(colors: string[], expect: string[]): boolean {
  let e = expect.slice();
  for (let r = 0; r < 4; r++) {
    if (colors.every((c, i) => c === e[i])) return true;
    e = rotateGrid(e);
  }
  return false;
}

function dumpRegion(name: string, pd: PixelData): void {
  // PHOTO_REGION="quest-01:140,125,225,230" → 打印该区域 cls/vRel ASCII
  const spec = process.env.PHOTO_REGION ?? '';
  const [want, box] = spec.split(':');
  if (want !== name || !box) return;
  const [x0, y0, x1, y1] = box.split(',').map(Number);
  const head = debugFacePipeline(pd);
  const CH = '.WROYGB';
  console.log(`  [region ${name}] cls 图（${x0},${y0})-(${x1},${y1})：W白R红O橙Y黄G绿B蓝 .=未分类`);
  for (let y = y0; y <= y1; y++) {
    let row = '';
    for (let x = x0; x <= x1; x++) {
      const id = head.cls[y * pd.width + x];
      row += CH[id + 1];
    }
    console.log(`  ${String(y).padStart(3)} ${row}`);
  }
  // 局部对比度（8×8 盒）独立复算：abcdefghijklmnopqrstuvwxyz 分布
  const BOX = 8;
  const bw = Math.ceil(pd.width / BOX);
  const bh = Math.ceil(pd.height / BOX);
  const sum = new Float32Array(bw * bh);
  const cnt = new Int32Array(bw * bh);
  for (let y = 0; y < pd.height; y++) {
    for (let x = 0; x < pd.width; x++) {
      const p = (y * pd.width + x) * 4;
      const bi = ((y / BOX) | 0) * bw + ((x / BOX) | 0);
      sum[bi] += 0.299 * pd.data[p] + 0.587 * pd.data[p + 1] + 0.114 * pd.data[p + 2];
      cnt[bi]++;
    }
  }
  console.log('  vRel 图（8×8 盒）：.-9=0~0.9 a=1.0~1.1 b=1.1~1.3 c=1.3~1.5 d=1.5~1.8 e=1.8~2.2 f=2.2~3 z=3+');
  for (let y = y0; y <= y1; y++) {
    let row = '';
    for (let x = x0; x <= x1; x++) {
      const p = (y * pd.width + x) * 4;
      const lum = 0.299 * pd.data[p] + 0.587 * pd.data[p + 1] + 0.114 * pd.data[p + 2];
      const bi = ((y / BOX) | 0) * bw + ((x / BOX) | 0);
      const rel = lum / Math.max(sum[bi] / Math.max(cnt[bi], 1), 10);
      row += rel < 0.9 ? '.' : rel < 1.0 ? '-' : rel < 1.1 ? '9' : rel < 1.3 ? 'a' : rel < 1.5 ? 'b' : rel < 1.8 ? 'c' : rel < 2.2 ? 'd' : rel < 3 ? 'e' : 'z';
    }
    console.log(`  ${String(y).padStart(3)} ${row}`);
  }
  // 原始亮度（0~255 灰度，16 级）帮助判断阴影贴纸的绝对水平
  console.log('  luma 图：. <8, 数字=亮度/32（0~7）');
  for (let y = y0; y <= y1; y++) {
    let row = '';
    for (let x = x0; x <= x1; x++) {
      const p = (y * pd.width + x) * 4;
      const lum = 0.299 * pd.data[p] + 0.587 * pd.data[p + 1] + 0.114 * pd.data[p + 2];
      row += lum < 8 ? '.' : String(Math.min(9, Math.floor(lum / 32)));
    }
    console.log(`  ${String(y).padStart(3)} ${row}`);
  }
}

function main(): void {
  mkdirSync(TMP_DIR, { recursive: true });
  const files = readdirSync(IMG_DIR)
    .filter((f) => /\.(jpe?g|png)$/i.test(f))
    .sort();
  if (files.length === 0) {
    console.log('verification-images/ 中没有照片');
    process.exit(1);
  }
  if (process.env.PHOTO_BENCH === '1') {
    const pd = loadDetectFrame(join(IMG_DIR, files[0]), 'bench');
    detectFace(pd); // 预热
    const t0 = process.hrtime.bigint();
    const N = 50;
    for (let i = 0; i < N; i++) detectFace(pd);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6 / N;
    console.log(`detectFace ×${N} 平均 ${ms.toFixed(2)} ms/帧（检测预算 200ms@5Hz）`);
  }
  let pass = 0;
  for (const f of files) {
    const src = join(IMG_DIR, f);
    const name = f.replace(/\.[^.]+$/, '');
    const pd = loadDetectFrame(src, name);
    const dr = detectFace(pd);
    console.log(`\n== ${f} ==`);
    if (dr.ok) {
      const rows = [0, 3, 6]
        .map((s) => dr.colors.slice(s, s + 3).map((c) => (c ?? '?').padEnd(6)).join(' '))
        .join('\n  ');
      const gb = dr.gridBox;
      console.log(
        `  检出  格=${Math.round(dr.fillRatio * 9)}/9  pitch=${gb ? gb.pitch.toFixed(1) : '?'}px  块=${dr.componentsRaw}→${dr.components}`,
      );
      console.log(`  ${rows}`);
      if (DEBUG && gb) {
        // 逐格采样统计：中心 3×3 均值 rgb → HSV + 置信度
        const ux = Math.cos(gb.angle);
        const uy = Math.sin(gb.angle);
        for (let j = 0; j < 3; j++) {
          for (let i = 0; i < 3; i++) {
            const cx0 = gb.cx + ((i - 1) * gb.pitch) * ux - ((j - 1) * gb.pitch) * uy;
            const cy0 = gb.cy + ((i - 1) * gb.pitch) * uy + ((j - 1) * gb.pitch) * ux;
            let sr = 0;
            let sg = 0;
            let sb = 0;
            let cnt = 0;
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                const x = Math.round(cx0) + dx;
                const y = Math.round(cy0) + dy;
                if (x < 0 || y < 0 || x >= pd.width || y >= pd.height) continue;
                const p = (y * pd.width + x) * 4;
                sr += pd.data[p];
                sg += pd.data[p + 1];
                sb += pd.data[p + 2];
                cnt++;
              }
            }
            if (!cnt) continue;
            const r = sr / cnt;
            const g = sg / cnt;
            const b = sb / cnt;
            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            const v = max / 255;
            const sat = max === 0 ? 0 : (max - min) / max;
            let hue = 0;
            if (max !== min) {
              if (max === r) hue = 60 * (((g - b) / (max - min)) % 6);
              else if (max === g) hue = 60 * ((b - r) / (max - min) + 2);
              else hue = 60 * ((r - g) / (max - min) + 4);
              if (hue < 0) hue += 360;
            }
            console.log(
              `    cell(${i},${j}) rgb=(${r.toFixed(0)},${g.toFixed(0)},${b.toFixed(0)}) h=${hue.toFixed(0)} s=${sat.toFixed(2)} v=${v.toFixed(2)} conf=${dr.cellConfidence[j * 3 + i].toFixed(2)} → ${(dr.colors[j * 3 + i] ?? '?').padEnd(6)}`,
            );
          }
        }
      }
    } else {
      console.log(
        `  未检出  块=${dr.componentsRaw}→${dr.components}  tooSmall=${dr.tooSmall} tooDark=${dr.tooDark} 彩色占比=${dr.coloredRatio.toFixed(2)}`,
      );
    }
    const expect = EXPECTED[f];
    if (DEBUG) dumpDebug(name, pd, dr);
    dumpRegion(name, pd);
    if (expect) {
      const expRows = [0, 3, 6].map((s) => expect.slice(s, s + 3).map((c) => c.padEnd(6)).join(' ')).join('\n  ');
      console.log(`  期望(读图) 旋转任意:\n  ${expRows}`);
      if (dr.ok) {
        const got = dr.colors.map((c) => c ?? '?');
        if (matchExpected(got, expect)) {
          console.log('  对照: 匹配 ✓');
          pass++;
        } else {
          const diff = got.filter((c, i) => c !== expect[i]).length;
          console.log(`  对照: 不完全匹配（含旋转），差 ${diff}+ 格 —— 需人工核对`);
        }
      }
    } else {
      console.log('  （无期望色盘，仅报告检测状态）');
    }
  }
  console.log(`\n照片对照: ${pass} 张精确匹配 / ${files.length} 张`);
}

main();
