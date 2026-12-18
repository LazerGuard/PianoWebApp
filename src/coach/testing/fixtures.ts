// Test helpers: turn synthetic performances into judged sessions with a simple greedy matcher.
import { beatsToMs, playableNotes, songFromText } from '../../core/music';
import { synthPerformance, type SynthOptions } from '../../core/testing/synth';
import type { MatchRecord, PlayedNote, ScoreNote, Session, SessionSettings, Song } from '../../core/types';

/** A 8-bar, 4/4 song, both hands, 100 bpm. */
export function testSong(bars = 8, id = 'song-a'): Song {
  const r = Array.from({ length: bars }, (_, i) => ['C4:1 D4:1 E4:1 F4:1', 'G4:1 F4:1 E4:1 D4:1', 'E4:1 G4:1 C5:1 G4:1'][i % 3]).join(' | ');
  const l = Array.from({ length: bars }, (_, i) => (i % 2 ? 'G2:2 D3:2' : 'C3:2 G3:2')).join(' | ');
  return songFromText({ id, title: 'Fixture', bpm: 100, right: r, left: l });
}

export type MatchOpts = { hands?: 'L' | 'R' | 'both'; bpm: number; refStartMs?: number; correctMs?: number; from?: number; to?: number; hesitate?: { measures: number[]; ms: number } };

/**
 * Greedy matcher: walks played notes in time order, pairs each with the nearest unmatched score note of the
 * same pitch (known hesitations are passed in via `hesitate`), marks near-in-time different pitches as wrong, the rest as extra.
 * Score notes in the played bar range that stay unmatched are missed.
 */
export function performanceToMatches(song: Song, played: PlayedNote[], o: MatchOpts): MatchRecord[] {
  const hands = o.hands ?? 'both';
  const all = playableNotes(song, hands).filter((n) => n.measure >= (o.from ?? 1) && n.measure <= (o.to ?? Infinity));
  const order = played.map((p, i) => ({ p, i })).sort((a, b) => a.p.onMs - b.p.onMs);
  if (!order.length) return [];
  // bar range covered by the performance: from the first matching pitch..., approximated by pitch search
  const refStart = o.refStartMs ?? order[0].p.onMs;
  const first = all.find((n) => n.pitch === order[0].p.pitch) ?? all[0];
  const t0 = first.onsetBeats;
  const used = new Set<string>();
  const out: MatchRecord[] = [];
  const pauseFor = (n: ScoreNote) => (o.hesitate?.measures ?? []).filter((m) => m <= n.measure).length * (o.hesitate?.ms ?? 0);
  const due = (n: ScoreNote) => refStart + beatsToMs(n.onsetBeats - t0, o.bpm) + pauseFor(n);
  const limit = o.correctMs ?? 100;
  const classify = (t: number) => (t < -limit ? 'early' : t > limit ? 'late' : 'correct') as 'early' | 'late' | 'correct';
  for (const { p, i } of order) {
    let best: ScoreNote | undefined;
    for (const n of all) {
      if (used.has(n.id) || n.pitch !== p.pitch) continue;
      if (Math.abs(due(n) - p.onMs) > 700) continue;
      if (!best || Math.abs(due(n) - p.onMs) < Math.abs(due(best) - p.onMs)) best = n;
    }
    if (best) {
      used.add(best.id);
      const t = p.onMs - due(best);
      out.push({ scoreNoteId: best.id, playedIndex: i, result: classify(t), timingMs: t });
      continue;
    }
    const near = all.filter((n) => !used.has(n.id) && Math.abs(due(n) - p.onMs) < 300).sort((a, b) => Math.abs(due(a) - p.onMs) - Math.abs(due(b) - p.onMs))[0];
    if (near) { used.add(near.id); out.push({ scoreNoteId: near.id, playedIndex: i, result: 'wrong' }); }
    else out.push({ playedIndex: i, result: 'extra' });
  }
  // missed: unmatched notes inside the bar range of the matched ones
  const bars = out.flatMap((m) => (m.scoreNoteId ? [song.notes.find((n) => n.id === m.scoreNoteId)!.measure] : []));
  const lo = Math.min(...bars), hi = Math.max(...bars);
  for (const n of all) if (!used.has(n.id) && n.measure >= lo && n.measure <= hi) out.push({ scoreNoteId: n.id, result: 'missed' });
  return out;
}

export type Seg = { from: number; to: number } & SynthOptions;

/** Concatenate synth segments (each a bar range with its own options) into one continuous performance. */
export function segmented(song: Song, segs: Seg[], base: SynthOptions = {}): PlayedNote[] {
  const bpm = (song.tempoBpm * (base.tempoPct ?? 100)) / 100;
  const start = base.startMs ?? 1000;
  const firstBeat = (m: number) => song.measures[m - 1].startBeats;
  const base0 = firstBeat(segs[0].from);
  return segs.flatMap((s, k) => {
    const startMs = start + beatsToMs(firstBeat(s.from) - base0, bpm) + (s.startMs ?? 0);
    return synthPerformance(song, { ...base, seed: (base.seed ?? 7) + k, ...s, fromMeasure: s.from, toMeasure: s.to, startMs });
  }).sort((a, b) => a.onMs - b.onMs);
}

let counter = 0;
/** Build a Session from a performance. `at` is the session start (ISO). */
export function makeSession(
  song: Song, played: PlayedNote[],
  o: { at: string; hesitate?: MatchOpts['hesitate']; from?: number; to?: number; hands?: 'L' | 'R' | 'both'; tempoPct?: number; mode?: SessionSettings['mode']; refStartMs?: number; jumps?: Session['jumps'] },
): Session {
  const hands = o.hands ?? 'both', tempoPct = o.tempoPct ?? 100;
  const bpm = (song.tempoBpm * tempoPct) / 100;
  return {
    id: `s${++counter}`, songId: song.id, startedAt: o.at, endedAt: new Date(Date.parse(o.at) + 60000).toISOString(),
    played, settings: { mode: o.mode ?? 'playalong', hands, tempoPct },
    matches: performanceToMatches(song, played, { hands, bpm, refStartMs: o.refStartMs, from: o.from, to: o.to, hesitate: o.hesitate }),
    jumps: o.jumps,
  };
}

/** ISO timestamps one hour apart, oldest first: day(0) < day(1) < ... */
export const at = (i: number) => new Date(Date.UTC(2026, 0, 1, i)).toISOString();
