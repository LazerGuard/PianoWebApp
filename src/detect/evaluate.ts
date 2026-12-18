// Offline evaluation of the detector on synthetic performances: hit rates and timings.
import { beatsToMs, playableNotes } from '../core/music';
import { rng, synthPerformance, type SynthOptions } from '../core/testing/synth';
import type { HandsSetting, Song } from '../core/types';
import type { DetectIndex } from './index';
import { createTracker, type TrackerOptions, type TrackerResult } from './tracker';

export type EvalTrial = { songId: string; hands: HandsSetting; fromMeasure: number; tempoPct: number; seed: number };

export type EvalOptions = {
  trials?: number;
  songIds?: string[]; // songs to play (default: every song in the index)
  seed?: number;
  notes?: number; // check the answer after this many played notes
  hands?: HandsSetting[];
  tempoRange?: [number, number];
  synth?: SynthOptions; // noise settings
  tracker?: TrackerOptions;
};

export type EvalReport = {
  trials: number;
  hitRate: number; // right song and bar (or an equally-matching place it reports) after `notes` notes
  songRate: number; // right song after `notes` notes
  looseBarRate: number; // right song, bar within ±1
  stayRate: number; // fraction of later notes (after `notes`) with the right song and bar ±1
  meanNotesToLock: number; // first note from which song and bar ±1 stay right for 4 notes
  msPerNote: number;
  maxMsPerNote: number;
  failures: (EvalTrial & { got?: string })[];
};

export const DEFAULT_NOISE: SynthOptions = { jitterMs: 30, wrongRate: 0.05, missRate: 0.05, extraRate: 0.03 };

/** The score bar a played note belongs to, from its time (synthPerformance has no drift by default). */
export function truthMeasures(song: Song, played: { onMs: number }[], hands: HandsSetting, fromMeasure: number, tempoPct: number, startMs = 1000): number[] {
  const notes = playableNotes(song, hands).filter((n) => n.measure >= fromMeasure);
  const t0 = notes[0].onsetBeats;
  const bpm = (song.tempoBpm * tempoPct) / 100;
  return played.map((p) => {
    let best = notes[0], bd = Infinity;
    for (const n of notes) {
      const d = Math.abs(startMs + beatsToMs(n.onsetBeats - t0, bpm) - p.onMs);
      if (d < bd) { bd = d; best = n; }
    }
    return best.measure;
  });
}

export function randomTrials(songs: Song[], o: EvalOptions = {}): EvalTrial[] {
  const r = rng(o.seed ?? 1);
  const hands = o.hands ?? ['L', 'R', 'both'];
  const [t0, t1] = o.tempoRange ?? [60, 120];
  return Array.from({ length: o.trials ?? 100 }, () => {
    const song = songs[Math.floor(r.next() * songs.length)];
    const h = hands[Math.floor(r.next() * hands.length)];
    const bars = song.measures.length;
    return {
      songId: song.id, hands: h,
      fromMeasure: 1 + Math.floor(r.next() * Math.max(1, bars - 2)),
      tempoPct: Math.round(t0 + r.next() * (t1 - t0)),
      seed: 1 + Math.floor(r.next() * 1e9),
    };
  });
}

const matches = (r: TrackerResult, songId: string, measure: number, tol: number) =>
  (r.songId === songId && Math.abs((r.measure ?? -99) - measure) <= tol) ||
  (r.ambiguousWith ?? []).some((c) => c.songId === songId && Math.abs(c.measure - measure) <= tol);

export function evaluateDetection(index: DetectIndex, o: EvalOptions = {}): EvalReport {
  const songs = index.songs;
  const N = o.notes ?? 8;
  const trials = randomTrials(o.songIds ? songs.filter((x) => o.songIds!.includes(x.id)) : songs, o);
  let hit = 0, song = 0, loose = 0, stayHits = 0, stayTotal = 0, lockSum = 0, lockCount = 0, ms = 0, notesTotal = 0, maxMs = 0;
  const failures: EvalReport['failures'] = [];
  for (const t of trials) {
    const s = songs.find((x) => x.id === t.songId)!;
    const played = synthPerformance(s, { ...DEFAULT_NOISE, ...o.synth, hands: t.hands, fromMeasure: t.fromMeasure, tempoPct: t.tempoPct, seed: t.seed });
    const truth = truthMeasures(s, played, t.hands, t.fromMeasure, t.tempoPct, o.synth?.startMs ?? 1000);
    const tr = createTracker(index, o.tracker);
    const results: TrackerResult[] = [];
    for (const p of played) {
      const a = performance.now();
      results.push(tr.onNote(p));
      const d = performance.now() - a;
      ms += d; notesTotal++; if (d > maxMs) maxMs = d;
    }
    const k = Math.min(N, played.length) - 1;
    const r = results[k];
    if (r.songId === t.songId || (r.ambiguousWith ?? []).some((c) => c.songId === t.songId)) song++;
    if (matches(r, t.songId, truth[k], 0)) hit++;
    else failures.push({ ...t, got: `${r.songId ?? '-'}@${r.measure ?? '-'} (want ${truth[k]}, conf ${r.confidence})` });
    if (matches(r, t.songId, truth[k], 1)) loose++;
    for (let i = k + 1; i < results.length; i++) {
      stayTotal++;
      if (matches(results[i], t.songId, truth[i], 1)) stayHits++;
    }
    for (let i = 0; i < results.length; i++) {
      let ok = true;
      for (let j = i; j < Math.min(results.length, i + 4); j++) if (!matches(results[j], t.songId, truth[j], 1)) { ok = false; break; }
      if (ok) { lockSum += i + 1; lockCount++; break; }
    }
  }
  const n = trials.length;
  return {
    trials: n, hitRate: hit / n, songRate: song / n, looseBarRate: loose / n,
    stayRate: stayTotal ? stayHits / stayTotal : 1,
    meanNotesToLock: lockCount ? lockSum / lockCount : Infinity,
    msPerNote: ms / Math.max(1, notesTotal), maxMsPerNote: maxMs, failures,
  };
}
