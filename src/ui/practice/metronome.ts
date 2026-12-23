// WebAudio metronome scheduled against the performance.now() timebase.
import { perfToCtxTime, scheduleClick } from '../../midi/calibration';

let sharedCtx: AudioContext | undefined;
export function getAudioContext(): AudioContext | undefined {
  if (typeof AudioContext === 'undefined') return undefined;
  sharedCtx ??= new AudioContext();
  // iPads also have an 'interrupted' state, after the screen was locked
  if (sharedCtx.state !== 'running' && sharedCtx.state !== 'closed') void sharedCtx.resume();
  return sharedCtx;
}

export type MetronomeOptions = {
  firstBeatMs: number; // performance.now() time of the first click
  bpm: number;
  beatsPerBar: number;
  /** Stop after this many clicks (e.g. a count-in only). Infinity = until stop(). */
  maxClicks?: number;
  volume?: number;
};

export class Metronome {
  private timer?: ReturnType<typeof setInterval>;
  private next = 0;

  start(o: MetronomeOptions) {
    this.stop();
    const ctx = getAudioContext();
    if (!ctx) return;
    const interval = 60000 / o.bpm;
    const max = o.maxClicks ?? Infinity;
    this.next = 0;
    const pump = () => {
      if (ctx.state !== 'running') return; // no sound until the page was clicked once; the count-in is also shown
      const horizon = performance.now() + 150;
      while (this.next < max) {
        const t = o.firstBeatMs + this.next * interval;
        if (t > horizon) break;
        if (t >= performance.now() - 10) scheduleClick(ctx, perfToCtxTime(ctx, t), this.next % o.beatsPerBar === 0, o.volume ?? 0.3);
        this.next++;
      }
      if (this.next >= max) this.stop();
    };
    pump();
    this.timer = setInterval(pump, 40);
  }

  stop() {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }
}
