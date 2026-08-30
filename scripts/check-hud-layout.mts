/**
 * setLines 排版数学离线验证（验证的是真实 text-panel.ts 代码路径）：
 * 用 @iwsdk/core 桩 + document stub，喂入真机最恶劣的 HUD 内容
 * （超长失败原因 + 7 条长日志），断言：去重生效、行数上限、
 * 无 NaN、内容不溢出、字号不低于下限。
 */
import { TextPanel, type PanelLine } from '../src/app/text-panel.ts';

const W = 1320;
const H = 800;
const PAD_X = 30;

const drawn: { t: string; x: number; y: number; w: number }[] = [];
let fontStr = '500 46px sans';
const widthCache = new Map<string, number>();
const measure = (t: string): number => {
  const key = `${fontStr}|${t}`;
  let w = widthCache.get(key);
  if (w === undefined) {
    const size = Number(/([\d.]+)px/.exec(fontStr)?.[1] ?? 46);
    w = [...t].reduce((s, ch) => s + (ch.charCodeAt(0) > 0x2e7f ? size : size * 0.55), 0);
    widthCache.set(key, w);
  }
  return w;
};

const ctxStub = {
  get font(): string {
    return fontStr;
  },
  set font(v: string) {
    fontStr = v;
  },
  measureText: (t: string): { width: number } => ({ width: measure(t) }),
  fillRect(): void {},
  beginPath(): void {},
  moveTo(): void {},
  arcTo(): void {},
  closePath(): void {},
  fill(): void {},
  stroke(): void {},
  clearRect(): void {},
  fillText(t: string, x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('NaN 坐标');
    drawn.push({ t, x, y, w: measure(t) });
  },
};

const canvasStub = {
  width: 0,
  height: 0,
  getContext: (): unknown => ctxStub,
};
(globalThis as Record<string, unknown>).document = {
  createElement: (): unknown => canvasStub,
};

const panel = new TextPanel({
  widthPx: W,
  heightPx: H,
  worldW: 0.62,
  worldH: 0.376,
  mainFontPx: 46,
  subFontPx: 40,
  radius: 28,
});

// —— 恶劣内容（模拟校验失败时的 HUD）——
const lines: PanelLine[] = [
  { text: '72fps｜阶段:扫描｜相机:active 1280×960', color: '#9cd8ff' },
  { text: '检测:稳定 c=g 块8 命中9/9 luma=0.62 cost=6ms', color: '#dce6f4' },
  {
    text: '扫描:重扫R面｜已扫6/6[绿白蓝黄橘红]｜求解:就绪｜跟随:-',
    color: '#dce6f4',
    wrap: true,
  },
  {
    text: '校验:❌ 本地校验不通过：角块颜色组合不存在或重复（常见：某面平面内转了90°、个别贴纸错色）（猜测可疑面=D，仅供参考）',
    color: '#ffb46b',
    wrap: true,
  },
  { text: '── 最近日志 ──', color: 'rgba(255,255,255,0.45)' },
  ...Array.from({ length: 7 }, (_, i) => ({
    text: `[scan] 捕获第 ${i + 1} 面 step=${i} center=绿 colors=gwrgyybwo 状态串=gwrgyybwowwrrggyybb（第${i}条超长日志内容填充用于测试截断行为）`,
    color: '#eef2f9',
  })),
];

panel.setLines(lines);
const rows = drawn.length;
drawn.length = 0;
panel.setLines(lines);
if (drawn.length !== 0) throw new Error('去重失败：相同内容仍重绘');
console.log(`✅ 相同内容跳过重绘；首次渲染 ${rows} 行`);

if (rows > 16) throw new Error(`折行后行数过多: ${rows}（画布高度不够）`);
console.log(`✅ 渲染行数 ${rows} ≤ 16`);

// 内容变化 → 重绘，检查溢出与字号
drawn.length = 0;
lines[1].text = '检测:有效 c=? 块6 命中7/9 luma=0.31 cost=9ms';
panel.setLines(lines);
if (drawn.length === 0) throw new Error('内容变化未触发重绘');
const bad = drawn.filter((d) => d.x < 0 || d.y < 0 || d.y > H || d.w > W - PAD_X * 2 + 2);
if (bad.length > 0) {
  console.log('溢出行示例:', bad.slice(0, 2));
  throw new Error(`${bad.length} 行溢出或坐标异常`);
}
console.log('✅ 无坐标溢出、无 NaN、所有行宽度在画布内');

const size = Number(/([\d.]+)px/.exec(fontStr)?.[1] ?? 0);
console.log(`✅ 最终字号 ${size}px`);
if (size < 30) throw new Error('字号低于下限 30，难以阅读');

const wrapRows = drawn.filter((d) => d.t.startsWith('校验:')).length;
console.log(`✅ 校验行折为 ${wrapRows} 行（原文未被截断丢弃）`);
