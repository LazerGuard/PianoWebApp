// A small synthesised piano for the coach's examples: a few harmonics with a hammer-like attack and a long decay.
import { perfToCtxTime } from '../../midi/calibration';
import type { DemoNote } from '../../lesson/runner';
import { getAudioContext } from '../practice/metronome';

const HARMONICS = [1, 0.5, 0.26, 0.16, 0.08, 0.05, 0.03];
let wave: PeriodicWave | undefined;
let waveCtx: AudioContext | undefined;

/** Schedule notes given on the performance.now() clock. Returns a function that fades them out. */
export function playPiano(notes: DemoNote[]): () => void {
  const ctx = getAudioContext();
  if (!ctx) return () => undefined;
  if (!wave || waveCtx !== ctx) {
    wave = ctx.createPeriodicWave(new Float32Array(HARMONICS.length + 1), new Float32Array([0, ...HARMONICS]));
    waveCtx = ctx;
  }
  const out = ctx.createGain();
  out.gain.value = 0.5;
  const limiter = ctx.createDynamicsCompressor();
  out.connect(limiter).connect(ctx.destination);
  const oscs: OscillatorNode[] = [];
  for (const n of notes) {
    const at = Math.max(ctx.currentTime + 0.01, perfToCtxTime(ctx, n.atMs));
    const len = Math.max(0.12, (n.durationMs / 1000) * 0.96);
    const f = 440 * 2 ** ((n.pitch - 69) / 12);
    // low strings ring longer than high ones
    const ring = Math.min(6, Math.max(0.5, 3.2 * 2 ** ((60 - n.pitch) / 24)));
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.42, at + 0.006);
    env.gain.setTargetAtTime(0.24, at + 0.006, 0.05);
    env.gain.setTargetAtTime(0, at + 0.12, ring / 3);
    env.gain.setTargetAtTime(0, at + len, 0.05);
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.setValueAtTime(Math.min(12000, f * 7), at);
    tone.frequency.setTargetAtTime(Math.min(9000, f * 2.5), at, 0.35);
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(wave);
    osc.frequency.value = f;
    osc.connect(tone).connect(env).connect(out);
    osc.start(at);
    osc.stop(at + len + 0.4);
    oscs.push(osc);
  }
  return () => {
    out.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
    for (const o of oscs) {
      try {
        o.stop(ctx.currentTime + 0.2);
      } catch {
        // already over
      }
    }
    setTimeout(() => out.disconnect(), 400);
  };
}
