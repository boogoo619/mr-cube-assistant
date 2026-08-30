/**
 * 左手面板 UI 离线校验 + 预览生成（真实绘制代码路径）。
 *
 * 断言（对应既往问题）：
 * 1. 任一布局内，按钮矩形（含 1.5mm 命中外扩）两两不相交 —— 命中区重叠修复；
 * 2. 按钮间隙 ≥10mm、目标 ≥2cm 见方（DESIGN §7.4 / Meta 近场按钮规范）；
 * 3. 长按进度环外缘在重扫键画布内 —— 读条环尺寸修复；
 * 4. 文字估宽不超出键宽；所有键在面板内容区（±80mm × ±46mm）内；
 * 5. 各布局可见键数量正确（自动 5 / 手动 4 / 校准 2 / 庆祝 1）；
 * 8. 触发几何：激活点向拇指侧偏 3cm、面板目标向小指侧偏 3cm，侧向错位 6cm；
 * 9. 展开闭锁：指尖压着键展开不触发（消除“展开即压键”），撤出后可正常点按；
 * 10. 收起安全裕度：按住最远端键（含穿透）距面板中心 < 收起阈值，不误收起；
 * 11. 按压滞回：单次按压期间键面附近抖动 / 深度穿透均不重触发，抬过释放
 *     阈值（键面上 8mm）解锁后方可再次触发。
 *
 * 同时把绘制结果合成为 SVG 预览（artifacts/panel-preview-*.svg）供人工目检。
 */
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeRecordingCanvas } from './panel-stubs/svg-canvas.ts';

const ROOT = resolve(import.meta.dirname, '..');
const TMP = resolve(ROOT, '.tmp');
mkdirSync(TMP, { recursive: true });

// ---- 全局 document / localStorage 桩（录制式 canvas） ----
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).document = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createElement: (_tag: string): any => makeRecordingCanvas(),
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).localStorage = {
  getItem: (): string | null => null,
  setItem: (): void => {},
};

const entryPath = resolve(TMP, 'panel-ui-entry.mjs');
const bundlePath = resolve(TMP, 'panel-ui-bundle.mjs');
writeFileSync(
  entryPath,
  `export { ControlPanelSystem, SPECS, COLLAPSE_DIST } from '${resolve(ROOT, 'src/systems/control-panel-system.ts')}';
export { makeHandSnapshot } from '${resolve(ROOT, 'src/app/hands.ts')}';
export { flowStubState, stubCalls } from '${resolve(ROOT, 'scripts/panel-stubs/follow-flow.ts')}';
export { viewfinderVisible, hudVisible } from '${resolve(ROOT, 'src/app/state.ts')}';
`,
);

const redirect = (name: string, filter: RegExp, target: string) => ({
  name,
  setup(b: import('esbuild').PluginBuild): void {
    b.onResolve({ filter }, () => ({ path: target }));
  },
});
const isPanelImporter = (importer: string): boolean => importer.includes('control-panel-system');

await build({
  entryPoints: [entryPath],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundlePath,
  logLevel: 'silent',
  plugins: [
    redirect('core-stub', /^@iwsdk\/core$/, resolve(ROOT, 'scripts/panel-stubs/core.ts')),
    {
      name: 'follow-stub',
      setup(b: import('esbuild').PluginBuild): void {
        b.onResolve({ filter: /^\.\/follow-flow-system$/ }, (args) =>
          isPanelImporter(args.importer)
            ? { path: resolve(ROOT, 'scripts/panel-stubs/follow-flow.ts') }
            : undefined,
        );
      },
    },
    {
      name: 'sfx-stub',
      setup(b: import('esbuild').PluginBuild): void {
        b.onResolve({ filter: /^\.\.\/app\/sounds$/ }, (args) =>
          isPanelImporter(args.importer)
            ? { path: resolve(ROOT, 'scripts/follow-stubs/sounds.ts') }
            : undefined,
        );
      },
    },
  ],
});

const { ControlPanelSystem, SPECS, COLLAPSE_DIST, makeHandSnapshot, flowStubState, stubCalls, viewfinderVisible, hudVisible } = (await import(
  pathToFileURL(bundlePath).href
)) as {
  ControlPanelSystem: new () => {
    init(): void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [k: string]: any;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  SPECS: any[];
  COLLAPSE_DIST: number;
  makeHandSnapshot: () => { [k: string]: any };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  flowStubState: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  stubCalls: { setMode: number; speedStep: number; next: number; rescan: number };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  viewfinderVisible: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  hudVisible: any;
};

const MM = 0.001;
const PX = 6; // PX_PER_MM，与源码一致
const HIT_PAD = 3 * MM;

const sys = new ControlPanelSystem();
// 手部视觉适配器桩：disableHandVisuals/stripHandVisualModels 走真实代码路径
const handAdapterStub = { toggleVisual(): void {}, visual: undefined as undefined };
sys.world = {
  createTransformEntity(): void {},
  input: {
    xr: { visualAdapters: { hand: { left: handAdapterStub, right: handAdapterStub } } },
  },
};
sys.init();

interface Results {
  name: string;
  pass: boolean;
  detail: string;
}
const results: Results[] = [];
const check = (name: string, pass: boolean, detail: string): void => {
  results.push({ name, pass, detail });
  console.log(`${pass ? '✅' : '❌'} ${name} — ${detail}`);
};

// ---------------------------------------------------------------------------
// 1-2. 布局几何：命中矩形两两不相交、间隙、最小尺寸、内容区边界
// ---------------------------------------------------------------------------
const layouts: Array<[string, string[]]> = [
  ['auto', ['speedDown', 'speedNormal', 'speedUp', 'toManual', 'rescan']],
  ['manual', ['prev', 'next', 'toAuto', 'rescan']],
  ['scan', ['scanCam', 'scanLog']],
];
let overlapFail = 0;
let gapFail = 0;
for (const [layout, ids] of layouts) {
  const specs = SPECS.filter((s) => ids.includes(s.id));
  for (let i = 0; i < specs.length; i++) {
    for (let j = i + 1; j < specs.length; j++) {
      const a = specs[i];
      const b = specs[j];
      const gapX = Math.abs(a.x - b.x) - (a.w + b.w) / 2 - HIT_PAD * 2;
      const gapY = Math.abs(a.y - b.y) - (a.h + b.h) / 2 - HIT_PAD * 2;
      // 命中矩形（含 pad）在任一轴分离即不相交
      const separated = Math.abs(a.x - b.x) > (a.w + b.w) / 2 + HIT_PAD * 2 ||
        Math.abs(a.y - b.y) > (a.h + b.h) / 2 + HIT_PAD * 2;
      if (!separated) overlapFail++;
      // 视觉间隙（不含 pad）在同行/同列 ≥10mm
      const visualGapX = Math.abs(a.x - b.x) - (a.w + b.w) / 2;
      const visualGapY = Math.abs(a.y - b.y) - (a.h + b.h) / 2;
      const sameRow = Math.abs(a.y - b.y) < Math.max(a.h, b.h) / 2;
      const sameCol = Math.abs(a.x - b.x) < Math.max(a.w, b.w) / 2;
      if ((sameRow && visualGapX < 10 * MM - 1e-9 && visualGapX > -1e-9) ||
          (sameCol && visualGapY < 10 * MM - 1e-9 && visualGapY > -1e-9)) gapFail++;
    }
  }
}
check('1 命中矩形两两不相交（含 1.5mm 外扩）', overlapFail === 0, `${overlapFail} 对相交`);
check('2a 同行/同列视觉间隙 ≥10mm', gapFail === 0, `${gapFail} 处不足`);

const minW = Math.min(...SPECS.map((s) => s.w));
const minH = Math.min(...SPECS.map((s) => s.h));
check('2b 最小目标 ≥2cm 见方', minW >= 0.02 && minH >= 0.02, `最小 ${minW / MM}×${minH / MM}mm`);

const OOB = SPECS.filter((s) => Math.abs(s.x) + s.w / 2 > 80.5 * MM || Math.abs(s.y) + s.h / 2 > 53 * MM);
check('4a 按钮均在面板内容区内', OOB.length === 0, OOB.length ? `${OOB.map((s) => s.id)} 超界` : '全部在内');

// 文字估宽（CJK 全宽、其他 0.55em）≤ 键宽 − 4mm
const estWidth = (s: { label: string; labelMm: number }): number =>
  [...s.label].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? 1 : 0.55) * s.labelMm, 0);
const textOOB = SPECS.filter((s) => s.label && estWidth(s) * MM > s.w - 4 * MM);
check(
  '4b 标签估宽不溢出',
  textOOB.length === 0,
  textOOB.length
    ? `${textOOB.map((s) => `${s.id}:${estWidth(s).toFixed(0)}mm>${((s.w - 4 * MM) / MM).toFixed(0)}mm`)}`
    : '全部适配',
);

// ---------------------------------------------------------------------------
// 场景驱动 + SVG 预览
// ---------------------------------------------------------------------------

interface Btn {
  spec: { id: string; x: number; y: number; w: number; h: number; shape: string };
  ctx: { svgBody(): string; arcs: { r: number; lineWidth: number }[] };
  canvasW: number;
  canvasH: number;
  dirty: boolean;
  ring: number;
  drawn: { ring: number };
  syncDraw(): void;
}

const panelSvg = (title: string): string => {
  const W = sys.baseCanvas.width;
  const H = sys.baseCanvas.height;
  const parts: string[] = [sys.baseCtx.svgBody()];
  for (const b of sys.buttons as Btn[]) {
    if (!(b as unknown as { mesh: { visible: boolean } }).mesh.visible) continue;
    const s = b.spec;
    const tx = W / 2 + (s.x / MM) * PX - b.canvasW / 2;
    const ty = H / 2 - (s.y / MM) * PX - b.canvasH / 2;
    parts.push(`<g transform="translate(${tx.toFixed(1)},${ty.toFixed(1)})">${b.ctx.svgBody()}</g>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<title>${title}</title>
${parts.join('\n')}
<text x="${W / 2}" y="${H - 8}" font-family="sans-serif" font-size="16" fill="#889" text-anchor="middle">${title}</text>
</svg>`;
};

const snapshot = (name: string): void => {
  writeFileSync(resolve(ROOT, 'artifacts', `panel-preview-${name}.svg`), panelSvg(name));
};

const setStates = (phase: string): void => {
  sys.refillVisible(flowStubState.celebrating, phase);
  sys.syncButtonStates(0.016, flowStubState.celebrating);
};

// 自动布局：标准档激活，悠闲 hover；重扫按下 + 长按 65% 环
{
  flowStubState.mode = 'auto';
  flowStubState.celebrating = false;
  flowStubState.speed = 1;
  sys.expanded = true;
  sys.hoverBtn = 'speed0';
  sys.pressedBtn = 'rescan';
  sys.longPressProgress = 0.65;
  setStates('following');
  const rescan = sys.byId.get('rescan') as Btn;
  // 3. 环外缘在画布内（录制到的所有弧的最大外缘）
  const ring = rescan.ctx.arcs.reduce((m, a) => Math.max(m, a.r + a.lineWidth / 2), 0);
  check(
    '3 长按环外缘在键画布内',
    ring <= rescan.canvasW / 2 + 0.01,
    `外缘 ${(ring / PX).toFixed(1)}mm ≤ 半宽 ${(rescan.canvasW / 2 / PX).toFixed(1)}mm`,
  );
  snapshot('auto');
  const visible = (sys.buttons as Btn[]).filter(
    (b) => (b as unknown as { mesh: { visible: boolean } }).mesh.visible,
  );
  check('5a 自动布局可见键 = 5', visible.length === 5, `实际 ${visible.length}`);
  sys.pressedBtn = null;
  sys.longPressProgress = 0;
}

// 手动布局：上一步禁用（第一步）
{
  flowStubState.mode = 'manual';
  flowStubState.canPrev = false;
  sys.hoverBtn = 'next';
  sys.lastBaseSig = '';
  setStates('following');
  snapshot('manual');
  const visible = (sys.buttons as Btn[]).filter(
    (b) => (b as unknown as { mesh: { visible: boolean } }).mesh.visible,
  );
  check('5b 手动布局可见键 = 4', visible.length === 4, `实际 ${visible.length}`);
  flowStubState.canPrev = true;
}

// 校准布局：两个显示开关（相机画面=开 / 日志面板=关 的混合态）
{
  flowStubState.mode = 'auto';
  viewfinderVisible.value = true;
  hudVisible.value = false;
  sys.hoverBtn = null;
  sys.lastBaseSig = '';
  setStates('scanning');
  snapshot('scan');
  const visible = (sys.buttons as Btn[]).filter(
    (b) => (b as unknown as { mesh: { visible: boolean } }).mesh.visible,
  );
  check(
    '5d 校准布局可见键 = 2（相机画面/日志面板）',
    visible.length === 2 && ['scanCam', 'scanLog'].every((id) => visible.some((b) => b.spec.id === id)),
    `实际 ${visible.map((b) => b.spec.id).join(',')}`,
  );
  const cam = sys.byId.get('scanCam') as { active: boolean };
  const log = sys.byId.get('scanLog') as { active: boolean };
  check(
    '5e 开关 active 绑定显示信号',
    cam.active === true && log.active === false,
    `cam=${cam.active} log=${log.active}`,
  );
  const caption = sys.baseCtx.texts.map((t: { t: string }) => t.t).join('|');
  check('5f 校准标题', caption.includes('校准 · 显示设置'), caption);
  hudVisible.value = true; // 还原，不影响后续用例
}

// 庆祝布局：仅重扫
{
  flowStubState.celebrating = true;
  sys.lastBaseSig = '';
  setStates('following');
  snapshot('celebrate');
  const visible = (sys.buttons as Btn[]).filter(
    (b) => (b as unknown as { mesh: { visible: boolean } }).mesh.visible,
  );
  check('5c 庆祝布局可见键 = 1（重扫）', visible.length === 1 && visible[0].spec.id === 'rescan', `实际 ${visible.map((b) => b.spec.id).join(',')}`);
  flowStubState.celebrating = false;
}

// 教学提示标题存在性 + 标题位置（必须在所有键上方，不被按钮遮挡）
{
  flowStubState.mode = 'auto';
  sys.teachUntil = 2;
  sys.lastBaseSig = '';
  setStates('following');
  const caption = sys.baseCtx.texts.map((t: { t: string }) => t.t).join('|');
  check('6 教学态标题提示', caption.includes('右手食指'), caption);
  sys.teachUntil = -1;
}

// 标题排版：画布 y 向下、面板 y 向上 —— 标题中心应在面板 y=+41mm（键顶 +33mm 之上）
{
  flowStubState.mode = 'auto';
  sys.lastBaseSig = '';
  setStates('following');
  const H = sys.baseCanvas.height;
  const cap = sys.baseCtx.texts.find((t: { t: string }) => t.t.includes('自动播放'));
  const panelYmm = H / 2 / PX - cap.y / PX;
  check(
    '7 标题位于所有按钮上方（不被遮挡）',
    cap !== undefined && panelYmm >= 36 && panelYmm <= 46,
    cap ? `标题面板 y=${panelYmm.toFixed(1)}mm（期望 41，键顶 +33）` : '未找到标题',
  );
}

// ---------------------------------------------------------------------------
// 8. 触发几何：激活点向拇指侧偏、面板目标向小指侧偏（两者侧向错位 6cm）
// ---------------------------------------------------------------------------
{
  // 头显与左手腕同 x，使朝头显分量不出现在侧向轴上，断言可精确到分量级。
  // headPos 由 update() 刷新，此处直接驱动（脚本既有模式）
  sys.headPos.set(0.25, 1.7, 0);
  const sideAxis = [1, 0, 0]; // 小指侧 = +X（食指侧 → 小指侧）
  sys.leftHand.wrist.set(0.25, 1.3, 0.35);
  sys.leftHand.middleMC.set(0.25, 1.38, 0.33);
  sys.leftHand.backNormal.set(0, 0, -1);
  sys.leftHand.sideAxis.set(...sideAxis);

  // 激活点 = middleMC − 3cm（拇指侧）+ 5cm（手背法向）
  const act = makeHandSnapshot().middleMC;
  sys.activationCenter(act);
  const actOk =
    Math.hypot(act.x - 0.22, act.y - 1.38, act.z - 0.28) < 1e-9;
  check('8a 激活点向拇指侧偏 3cm + 法向 5cm', actOk, `(${act.x.toFixed(3)}, ${act.y.toFixed(3)}, ${act.z.toFixed(3)})`);

  // 面板目标 = 腕 + upDir×10cm + 朝头显×2cm + 小指侧×3cm（期望值独立重推）
  const norm3 = (x: number, y: number, z: number): [number, number, number] => {
    const l = Math.hypot(x, y, z);
    return [x / l, y / l, z / l];
  };
  const tmpDir = norm3(0, 1.7 - 1.3, 0 - 0.35);
  const upDir = norm3(0.45 * tmpDir[0], 1 + 0.45 * tmpDir[1], 0.45 * tmpDir[2]);
  const expX = 0.25 + 0.1 * upDir[0] + 0.02 * tmpDir[0] + 0.03 * sideAxis[0];
  const expY = 1.3 + 0.1 * upDir[1] + 0.02 * tmpDir[1] + 0.03 * sideAxis[1];
  const expZ = 0.35 + 0.1 * upDir[2] + 0.02 * tmpDir[2] + 0.03 * sideAxis[2];
  sys.updateAnchoring(0.016);
  const tp = sys.panelTargetPos;
  const panelOk = Math.hypot(tp.x - expX, tp.y - expY, tp.z - expZ) < 1e-9;
  check('8b 面板目标向小指侧偏 3cm', panelOk, `(${tp.x.toFixed(3)}, ${tp.y.toFixed(3)}, ${tp.z.toFixed(3)})`);

  // 侧向错位 = 触发点与面板中心在侧向轴上的投影距离 = 3cm + 3cm
  const lateral = Math.abs((act.x - tp.x) * sideAxis[0] + (act.y - tp.y) * sideAxis[1] + (act.z - tp.z) * sideAxis[2]);
  check('8c 触发点与面板侧向错位 6cm', Math.abs(lateral - 0.06) < 1e-9, `${(lateral * 100).toFixed(1)}cm`);
}

// ---------------------------------------------------------------------------
// 9. 展开闭锁：指尖压着键展开不触发；撤出后可正常点按
// ---------------------------------------------------------------------------
{
  const BTN_REST_Z = 0.005; // 与源码一致
  flowStubState.mode = 'auto';
  sys.lastBaseSig = '';
  sys.expanded = false;
  sys.rightHand.tracked = true;
  // 桩 Group.worldToLocal 直通：indexTip 即面板局部坐标。
  // 指尖压在“切到手动”键中心、键面上方 2mm（hover 窗口内、未到按压深度）
  sys.rightHand.indexTip.set(-25 * MM, -21 * MM, BTN_REST_Z + 0.002);
  sys.setExpanded(true);
  const latchedAtExpand = sys.latched.has('toManual');
  check('9a 展开瞬间指尖下的键被预闭锁', latchedAtExpand, `latched=[${[...sys.latched].join(',')}]`);

  setStates('following');
  // 压至触发深度：因闭锁不得触发（消除“展开即压键”）
  sys.rightHand.indexTip.set(-25 * MM, -21 * MM, BTN_REST_Z - 0.004);
  sys.updatePoke(0.016);
  check('9b 闭锁期间按压不触发', sys.pressedBtn === null, `pressedBtn=${sys.pressedBtn}`);

  // 撤出矩形 → 闭锁解除
  sys.rightHand.indexTip.set(0, 0, 0.1);
  sys.updatePoke(0.016);
  check('9c 撤出后闭锁解除', !sys.latched.has('toManual'), `latched=[${[...sys.latched].join(',')}]`);

  // 重新伸入并按压 → 正常触发
  sys.rightHand.indexTip.set(-25 * MM, -21 * MM, BTN_REST_Z - 0.004);
  sys.updatePoke(0.016);
  check('9d 撤出后可正常点按', sys.pressedBtn === 'toManual', `pressedBtn=${sys.pressedBtn}`);
  sys.rightHand.tracked = false;
  sys.pressedBtn = null;
}

// ---------------------------------------------------------------------------
// 10. 收起安全裕度：按住任意键（含穿透最深）时距面板中心 < 收起阈值，不会误收起
// ---------------------------------------------------------------------------
{
  const maxReach = SPECS.reduce((m, s) => {
    const cx = Math.abs(s.x) + s.w / 2 + HIT_PAD; // 键矩形角（含 3mm 外扩）
    const cy = Math.abs(s.y) + s.h / 2 + HIT_PAD;
    const cz = 0.005 + 0.03; // 键静息面 + 最大穿透深度（面下 30mm 仍算命中）
    return Math.max(m, Math.hypot(cx, cy, cz));
  }, 0);
  check(
    '10 按住最远端键不触发收起',
    maxReach < COLLAPSE_DIST,
    `最远命中点 ${(maxReach * 1000).toFixed(0)}mm < 阈值 ${(COLLAPSE_DIST * 1000).toFixed(0)}mm`,
  );
}

// ---------------------------------------------------------------------------
// 11. 按压滞回：抖动 / 深度穿透不重触发；抬过释放阈值解锁后可再次触发
// ---------------------------------------------------------------------------
{
  const BTN_REST_Z = 0.005;
  const RELEASE_ABOVE = 0.008; // 与源码一致
  flowStubState.mode = 'auto';
  sys.lastBaseSig = '';
  // 用例 9 遗留闭锁清场：收起即清空 latched/pressedBtn
  sys.setExpanded(false);
  sys.setExpanded(true);
  sys.rightHand.tracked = true;
  stubCalls.setMode = 0;
  setStates('following');

  // “切到手动”键中心，压至触发深度 → 触发一次
  const bx = -25 * MM;
  const by = -21 * MM;
  sys.rightHand.indexTip.set(bx, by, BTN_REST_Z - 0.004);
  sys.updatePoke(0.016);
  check('11a 按压触发一次', stubCalls.setMode === 1, `setMode=${stubCalls.setMode}`);

  // 键面附近抖动：抬至面上 5mm（高于静息面、未过释放阈值）↔ 触发深度往返
  for (let i = 0; i < 6; i++) {
    sys.rightHand.indexTip.set(bx, by, i % 2 === 0 ? BTN_REST_Z + 0.005 : BTN_REST_Z - 0.004);
    sys.updatePoke(0.016);
  }
  check('11b 键面附近抖动不重触发', stubCalls.setMode === 1, `setMode=${stubCalls.setMode}`);

  // 深度穿透（超出 30mm 命中窗）后回弹：不解锁、不重触发
  sys.rightHand.indexTip.set(bx, by, BTN_REST_Z - 0.05);
  sys.updatePoke(0.016);
  sys.rightHand.indexTip.set(bx, by, BTN_REST_Z - 0.004);
  sys.updatePoke(0.016);
  check('11c 深度穿透不构成重触发路径', stubCalls.setMode === 1, `setMode=${stubCalls.setMode}`);

  // 抬过释放阈值 → 解锁；再次按压 → 第二次触发
  sys.rightHand.indexTip.set(bx, by, BTN_REST_Z + RELEASE_ABOVE + 0.001);
  sys.updatePoke(0.016);
  check('11d 抬过释放阈值解锁', !sys.latched.has('toManual'), `latched=[${[...sys.latched].join(',')}]`);
  sys.rightHand.indexTip.set(bx, by, BTN_REST_Z - 0.004);
  sys.updatePoke(0.016);
  check('11e 解锁后可再次触发', stubCalls.setMode === 2, `setMode=${stubCalls.setMode}`);
  sys.rightHand.tracked = false;
  sys.pressedBtn = null;
}

const failed = results.filter((r) => !r.pass);
console.log(`\n预览已生成：artifacts/panel-preview-{auto,manual,scan,celebrate}.svg`);
console.log(failed.length === 0 ? '全部通过' : `${failed.length} 项失败`);
process.exit(failed.length === 0 ? 0 : 1);
