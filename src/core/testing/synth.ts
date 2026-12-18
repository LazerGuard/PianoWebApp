// Generates realistic PlayedNote streams from a Song, for tests of the matcher, detector and coach.
import { beatsToMs, playableNotes } from '../music';
import type { PlayedNote, Song } from '../types';

export type SynthOptions = {
  hands?: 'L' | 'R' | 'both';
  tempoPct?: number; // 100 = song tempo
  fromMeasure?: number; // inclusive
  toMeasure?: number; // inclusive
  startMs?: number; // time of the first note
  jitterMs?: number; // stddev of random timing noise
  driftMsPerBeat?: number; // positive = dragging
  chordSpreadMs?: number; // max spread of notes in a chord
  wrongRate?: number; // probability a note is replaced by a neighbour pitch
  missRate?: number; // probability a note is skipped
  extraRate?: number; // probability of an extra random note after a note
  hesitateBeforeMeasures?: number[]; // add a pause before these bars
  hesitateMs?: number;
  seed?: number;
};

/** Small deterministic PRNG so tests are repeatable. */
export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s / 0xffffffff;
  };
  const gauss = () => {
    const u = Math.max(next(), 1e-9), v = next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  return { next, gauss };
}

export function synthPerformance(song: Song, o: SynthOptions = {}): PlayedNote[] {
  const r = rng(o.seed ?? 7);
  const bpm = (song.tempoBpm * (o.tempoPct ?? 100)) / 100;
  const from = o.fromMeasure ?? 1;
  const to = o.toMeasure ?? Infinity;
  const notes = playableNotes(song, o.hands ?? 'both').filter((n) => n.measure >= from && n.measure <= to);
  if (!notes.length) return [];
  const t0Beats = notes[0].onsetBeats;
  const start = o.startMs ?? 1000;
  const out: PlayedNote[] = [];
  let pauseMs = 0;
  const hesitated = new Set<number>();
  for (const n of notes) {
    if (o.hesitateBeforeMeasures?.includes(n.measure) && !hesitated.has(n.measure)) {
      hesitated.add(n.measure);
      pauseMs += o.hesitateMs ?? 800;
    }
    if (r.next() < (o.missRate ?? 0)) continue;
    const beats = n.onsetBeats - t0Beats;
    const ideal = start + beatsToMs(beats, bpm) + pauseMs + beats * (o.driftMsPerBeat ?? 0);
    const onMs = ideal + r.gauss() * (o.jitterMs ?? 0) + r.next() * (o.chordSpreadMs ?? 0);
    let pitch = n.pitch;
    if (r.next() < (o.wrongRate ?? 0)) pitch += r.next() < 0.5 ? -1 : 2;
    const durMs = beatsToMs(n.durationBeats, bpm) * 0.9;
    out.push({ pitch, velocity: 64 + Math.round(r.gauss() * 8), onMs, offMs: onMs + durMs });
    if (r.next() < (o.extraRate ?? 0)) out.push({ pitch: pitch + (r.next() < 0.5 ? 3 : -4), velocity: 50, onMs: onMs + 40, offMs: onMs + 200 });
  }
  return out.sort((a, b) => a.onMs - b.onMs);
}
