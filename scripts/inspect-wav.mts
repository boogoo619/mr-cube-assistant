// 分析 error.wav / tick.wav 的包络与频率特征，确认“滴滴滴”来源
import { readFileSync } from 'node:fs';

const analyze = (path): void => {
  const buf = readFileSync(path);
  const dataStart = buf.indexOf(Buffer.from('data'));
  const pcm = buf.subarray(dataStart + 8);
  const n = pcm.length / 2;
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;

  // 包络（50ms 窗口 RMS）找“几声蜂鸣”
  const win = 44100 * 0.01;
  const env: number[] = [];
  for (let s = 0; s < n; s += win) {
    let sum = 0;
    let cnt = 0;
    for (let i = s; i < Math.min(s + win, n); i++) {
      sum += samples[i] * samples[i];
      cnt++;
    }
    env.push(Math.sqrt(sum / cnt));
  }
  const peaks = env.map((v, i) => ({ v, i })).filter((x, idx, arr) =>
    x.v > 0.05 && (idx === 0 || arr[idx - 1].v <= x.v),
  );
  // 过零率估计主频（取能量最高段）
  let bestS = 0;
  let bestE = 0;
  {
    let s = 0;
    for (let e = 0; e < n; e++) {
      if (env[Math.floor((e / n) * env.length)] < 0.05) {
        if (e - s > bestE - bestS) {
          bestS = s;
          bestE = e;
        }
        s = e + 1;
      }
    }
    if (n - s > bestE - bestS) {
      bestS = s;
      bestE = n;
    }
  }
  let zc = 0;
  for (let i = bestS + 1; i < bestE; i++) {
    if ((samples[i - 1] < 0 && samples[i] >= 0) || (samples[i - 1] >= 0 && samples[i] < 0)) zc++;
  }
  const dur = n / 44100;
  const freq = zc / 2 / ((bestE - bestS) / 44100);
  const burstCount = (() => {
    let c = 0;
    let inBurst = false;
    for (const v of env) {
      if (v > 0.08 && !inBurst) {
        c++;
        inBurst = true;
      } else if (v <= 0.05) inBurst = false;
    }
    return c;
  })();
  console.log(
    `${path.split('/').pop()}: 时长=${dur.toFixed(2)}s 蜂鸣段≈${burstCount} 主频≈${freq.toFixed(0)}Hz 峰值=${Math.max(...env).toFixed(2)}`,
  );
};

analyze('/Users/libogong/AI/VibeCoding/魔方助手/public/audio/error.wav');
analyze('/Users/libogong/AI/VibeCoding/魔方助手/public/audio/tick.wav');
analyze('/Users/libogong/AI/VibeCoding/魔方助手/public/audio/pop.wav');
