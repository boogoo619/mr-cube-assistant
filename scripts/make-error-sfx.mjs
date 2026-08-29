// 生成柔和的 error.wav：下行双音（D4→Bb3 小三度），正弦+轻泛音，指数衰减
import { writeFileSync } from 'node:fs';

const SR = 44100;
const segs = [
  { freq: 294, dur: 0.16, vol: 1.0 }, // D4
  { freq: 233, dur: 0.26, vol: 0.9 }, // Bb3，衔接处轻微交叠
];
const overlap = 0.03;

const total = segs.reduce((s, x) => s + x.dur, 0) - overlap;
const n = Math.round(total * SR);
const out = new Float32Array(n);

let cursor = 0;
for (const seg of segs) {
  const start = Math.round(cursor * SR);
  const len = Math.round((seg.dur + overlap) * SR);
  for (let i = 0; i < len; i++) {
    const idx = start + i;
    if (idx >= n) break;
    const t = i / SR;
    const attack = Math.min(1, t / 0.012); // 12ms 淡入
    const decay = Math.exp(-3.2 * (t / seg.dur)); // 随段衰减
    const env = attack * decay;
    const s =
      Math.sin(2 * Math.PI * seg.freq * t) +
      0.22 * Math.sin(2 * Math.PI * seg.freq * 2 * t);
    out[idx] += 0.5 * seg.vol * env * s;
  }
  cursor += seg.dur - overlap;
}

// 归一化到 0.45 峰值，末端 20ms 淡出防爆音
let peak = 0;
for (const v of out) peak = Math.max(peak, Math.abs(v));
const k = 0.45 / peak;
const fade = Math.round(0.02 * SR);
for (let i = 0; i < n; i++) {
  let g = k;
  if (i >= n - fade) g *= (n - i) / fade;
  out[i] *= g;
}

const pcm = Buffer.alloc(n * 2);
for (let i = 0; i < n; i++) {
  pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(out[i] * 32767))), i * 2);
}
const header = Buffer.alloc(44);
header.write('RIFF', 0);
header.writeUInt32LE(36 + pcm.length, 4);
header.write('WAVE', 8);
header.write('fmt ', 12);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20); // PCM
header.writeUInt16LE(1, 22); // mono
header.writeUInt32LE(SR, 24);
header.writeUInt32LE(SR * 2, 28);
header.writeUInt16LE(2, 32);
header.writeUInt16LE(16, 34);
header.write('data', 36);
header.writeUInt32LE(pcm.length, 40);

writeFileSync(
  '/Users/libogong/AI/VibeCoding/魔方助手/public/audio/error.wav',
  Buffer.concat([header, pcm]),
);
console.log(`新 error.wav: ${(n / SR).toFixed(2)}s 峰值 0.45`);
