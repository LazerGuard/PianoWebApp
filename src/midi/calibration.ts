// Latency calibration: play metronome clicks, the user taps a key along, median offset -> settings.latencyMs.
import type { InputListener } from './events';

export type CalibrationResult = {
  offsetMs: number; // median (tap - click); use as latencyMs (clamped at 0 by the caller if wanted)
  samples: number[]; // per-tap offsets that were used
  spreadMs: number; // median absolute deviation, a rough reliability indicator
  ok: boolean; // enough consistent taps
};

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Pure: pair each tap with its nearest click (within half an interval) and take the median offset. */
export function computeLatencyOffset(clickTimes: number[], tapTimes: number[], minSamples = 3): CalibrationResult {
  if (!clickTimes.length) return { offsetMs: 0, samples: [], spreadMs: 0, ok: false };
  const sorted = [...clickTimes].sort((a, b) => a - b);
  const interval = sorted.length > 1 ? median(sorted.slice(1).map((t, i) => t - sorted[i])) : 1000;
  const used = new Set<number>();
  const samples: number[] = [];
  for (const tap of tapTimes) {
    let best = -1;
    for (let i = 0; i < sorted.length; i++) {
      if (used.has(i)) continue;
      if (best < 0 || Math.abs(tap - sorted[i]) < Math.abs(tap - sorted[best])) best = i;
    }
    if (best < 0 || Math.abs(tap - sorted[best]) > interval / 2) continue;
    used.add(best);
    samples.push(tap - sorted[best]);
  }
  const offsetMs = median(samples);
  const spreadMs = median(samples.map((s) => Math.abs(s - offsetMs)));
  return { offsetMs: Math.round(offsetMs), samples, spreadMs: Math.round(spreadMs), ok: samples.length >= minSamples && spreadMs < 60 };
}

/** Convert a performance.now() time to an AudioContext time. */
export function perfToCtxTime(ctx: AudioContext, perfMs: number): number {
  const ts = ctx.getOutputTimestamp?.();
  if (ts && ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) {
    return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
  }
  return ctx.currentTime + (perfMs - performance.now()) / 1000 - (ctx.outputLatency || ctx.baseLatency || 0);
}

/** Schedule one short click at an AudioContext time. */
export function scheduleClick(ctx: AudioContext, when: number, accent = false, gainValue = 0.4) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = accent ? 1600 : 1000;
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(gainValue, when + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(gain).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + 0.06);
}

export type CalibrationOptions = {
  subscribe: (fn: InputListener) => () => void;
  clicks?: number; // default 8
  intervalMs?: number; // default 600
  leadInMs?: number; // silence before the first click, default 500
  audioContext?: AudioContext;
  signal?: AbortSignal;
};

/**
 * Plays `clicks` metronome clicks and records note-on taps (raw, uncorrected timestamps).
 * Resolves after the last click + one interval.
 */
export async function runCalibration(o: CalibrationOptions): Promise<CalibrationResult> {
  const n = o.clicks ?? 8;
  const interval = o.intervalMs ?? 600;
  const ctx = o.audioContext ?? new AudioContext();
  if (ctx.state === 'suspended') await ctx.resume();
  const first = performance.now() + (o.leadInMs ?? 500);
  const clicks = Array.from({ length: n }, (_, i) => first + i * interval);
  clicks.forEach((t, i) => scheduleClick(ctx, perfToCtxTime(ctx, t), i === 0));
  const taps: number[] = [];
  const unsub = o.subscribe((e) => {
    if (e.type === 'noteon') taps.push(e.rawMs);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const id = setTimeout(resolve, clicks[n - 1] + interval - performance.now());
      o.signal?.addEventListener('abort', () => {
        clearTimeout(id);
        reject(new DOMException('Calibration aborted', 'AbortError'));
      });
    });
  } finally {
    unsub();
    if (!o.audioContext) void ctx.close();
  }
  return computeLatencyOffset(clicks, taps);
}
