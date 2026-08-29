/**
 * 生成 UI 音效 WAV（无第三方依赖）— node scripts/gen-audio.mjs
 */

import { writeFileSync, mkdirSync } from 'node:fs';

const SR = 44100;

const render = (duration, fn) => {
  const n = Math.floor(SR * duration);
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) data[i] = fn(i / SR, i / n);
  return data;
};

const norm = (data, peak = 0.8) => {
  let max = 0;
  for (const v of data) max = Math.max(max, Math.abs(v));
  if (max === 0) return data;
  const k = peak / max;
  for (let i = 0; i < data.length; i++) data[i] *= k;
  return data;
};

const wav = (data) => {
  const n = data.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, data[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
};

const env = (t, attack, release, dur) => {
  if (t < attack) return t / attack;
  if (t > dur - release) return Math.max(0, (dur - t) / release);
  return 1;
};

const sounds = {
  // 快门：短噪声爆点 + 低频冲击
  'shutter.wav': () => {
    let noiseState = 0;
    return norm(
      render(0.09, (t) => {
        const click =
          (Math.random() * 2 - 1) * Math.exp(-t * 90) * 0.9 +
          Math.sin(2 * Math.PI * 2400 * t) * Math.exp(-t * 70) * 0.35;
        noiseState += (Math.random() * 2 - 1 - noiseState) * 0.4;
        const body = Math.sin(2 * Math.PI * 180 * t) * Math.exp(-t * 36) * 0.5;
        return (click + noiseState * 0.06 * Math.exp(-t * 50)) * env(t, 0.001, 0.02, 0.09) + body;
      }),
    );
  },
  // 点按：清脆短哔
  'click.wav': () =>
    norm(
      render(0.07, (t) => {
        const f = 1900 - 500 * t / 0.07;
        return (
          (Math.sin(2 * Math.PI * f * t) * 0.8 + Math.sin(2 * Math.PI * 2 * f * t) * 0.2) *
          env(t, 0.002, 0.025, 0.07)
        );
      }),
      0.5,
    ),
  // 倒数滴答
  'tick.wav': () =>
    norm(
      render(0.06, (t) => {
        return (
          (Math.sin(2 * Math.PI * 1200 * t) * 0.7 + Math.sin(2 * Math.PI * 3000 * t) * 0.1) *
          env(t, 0.001, 0.02, 0.06)
        );
      }),
      0.42,
    ),
  // 倒数结束"开始"
  'go.wav': () =>
    norm(
      render(0.22, (t) => {
        const f = 660 + (990 - 660) * Math.min(t / 0.05, 1);
        return (
          (Math.sin(2 * Math.PI * f * t) + Math.sin(2 * Math.PI * f * 1.5 * t) * 0.3) *
          env(t, 0.004, 0.1, 0.22)
        );
      }),
      0.6,
    ),
  // 面点亮
  'pop.wav': () =>
    norm(
      render(0.12, (t) => {
        const f = 500 + 900 * Math.min(t / 0.08, 1);
        return Math.sin(2 * Math.PI * f * t) * env(t, 0.003, 0.05, 0.12);
      }),
      0.45,
    ),
  // 完成：上行琶音
  'success.wav': () => {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    return norm(
      render(1.0, (t) => {
        let v = 0;
        for (let i = 0; i < notes.length; i++) {
          const start = i * 0.11;
          if (t >= start && t < start + 0.5) {
            const lt = t - start;
            v +=
              Math.sin(2 * Math.PI * notes[i] * lt) *
              Math.exp(-lt * 5) *
              (i === notes.length - 1 ? 1 : 0.7);
          }
        }
        return v;
      }),
      0.75,
    );
  },
  // 错误/重复面：低沉短震
  'error.wav': () =>
    norm(
      render(0.18, (t) => {
        const f = 190;
        return (
          Math.sin(2 * Math.PI * f * t) * 0.8 +
          Math.sin(2 * Math.PI * f * 0.5 * t) * 0.4
        ) * env(t, 0.004, 0.08, 0.18);
      }),
      0.55,
    ),
};

mkdirSync('public/audio', { recursive: true });
for (const [name, gen] of Object.entries(sounds)) {
  writeFileSync(`public/audio/${name}`, wav(gen()));
  console.log(`✓ public/audio/${name}`);
}
