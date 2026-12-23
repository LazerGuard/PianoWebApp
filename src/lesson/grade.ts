// Turns one judged attempt into an Outcome: how it went, and in which bars it went wrong.
import { groupChords, playableNotes } from '../core/music';
import type { MatchRecord, PlayedNote, Song } from '../core/types';
import { computeWindows } from '../matcher/matcher';
import { inBars } from './sections';
import type { BarScore, Grade, LessonStep, Outcome } from './types';

export const CLEAN_NOTES = 0.95;
export const OK_NOTES = 0.85;
export const LOST_NOTES = 0.6;
/** Share of the right notes that must be in time for a clean run. */
export const CLEAN_TIMING = 0.7;
/** A constant offset up to this size (sound delay, laid-back playing) is not held against the player. */
const MAX_OFFSET_MS = 120;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0;
};

export type GradeInput = {
  records: MatchRecord[];
  played: PlayedNote[];
  /** The player stopped before the end. */
  stopped?: boolean;
  timingWindowScale?: number;
};

export function gradeAttempt(song: Song, step: LessonStep, { records, played, stopped, timingWindowScale }: GradeInput): Outcome {
  // every repeat in turn: one entry per note to be played
  const once = playableNotes(song, step.hands).filter((n) => inBars(n.measure, step.bars));
  const all = Array.from({ length: step.reps }, (_, pass) => once.map((n) => ({ ...n, id: `${pass}:${n.id}`, pass }))).flat();
  const byId = new Map(all.map((n) => [n.id, n]));
  const hit = new Map<string, MatchRecord>();
  const wrong = new Set<string>();
  let stray = 0; // wrong or extra keys
  for (const r of records) {
    const n = r.scoreNoteId ? byId.get(`${r.pass ?? 0}:${r.scoreNoteId}`) : undefined;
    if (n && (r.result === 'correct' || r.result === 'early' || r.result === 'late')) hit.set(n.id, r);
    else if (r.playedIndex !== undefined) {
      const key = played[r.playedIndex];
      stray++;
      // The matcher blames the lowest open note of the chord; the nearest one tells which hand slipped.
      if (n) wrong.add(key ? all.filter((x) => x.pass === n.pass && Math.abs(x.onsetBeats - n.onsetBeats) < 0.05).reduce((a, x) => (Math.abs(x.pitch - key.pitch) < Math.abs(a.pitch - key.pitch) ? x : a), n).id : n.id);
    }
  }
  const lastHit = all.reduce((a, n, i) => (hit.has(n.id) || wrong.has(n.id) ? i : a), -1);
  const reached = stopped ? all.slice(0, lastHit + 1) : all;
  const stoppedAt = stopped && reached.length < all.length ? all[lastHit + 1].measure : undefined;

  const bars = new Map<number, BarScore>();
  const bar = (m: number) => {
    let b = bars.get(m);
    if (!b) bars.set(m, (b = { bar: m, expected: 0, errors: 0, errorsL: 0, errorsR: 0 }));
    return b;
  };
  let right = 0;
  for (const n of reached) {
    const b = bar(n.measure);
    b.expected++;
    // notes steps end with every note right: what counts is that no wrong key came first
    if (hit.has(n.id) && !(step.kind === 'notes' && wrong.has(n.id))) right++;
    else {
      b.errors++;
      b[n.hand === 'L' ? 'errorsL' : 'errorsR']++;
    }
  }
  // Keys that belong to no expected note: half an error each, in the bar being played at the time.
  const extras = step.kind === 'tempo' ? records.filter((r) => r.result === 'extra').length : Math.max(0, stray - wrong.size);
  if (step.kind === 'tempo') {
    const anchors = [...hit.values()].map((r) => ({ ms: played[r.playedIndex!]?.onMs ?? 0, bar: byId.get(`${r.pass ?? 0}:${r.scoreNoteId}`)!.measure }));
    for (const r of records) {
      if (r.result !== 'extra' || r.playedIndex === undefined || !anchors.length) continue;
      const ms = played[r.playedIndex]?.onMs ?? 0;
      const near = anchors.reduce((a, b) => (Math.abs(b.ms - ms) < Math.abs(a.ms - ms) ? b : a));
      bar(near.bar).errors += 0.5;
    }
  }
  const notes = reached.length ? right / (reached.length + extras / 2) : 0;

  let timing: number | undefined;
  if (step.kind === 'tempo') {
    const offsets = [...hit.values()].flatMap((r) => (r.timingMs === undefined ? [] : [r.timingMs]));
    if (offsets.length >= 3) {
      const bias = Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, median(offsets)));
      const { correctMs } = computeWindows(step.tempoPct, { timingWindowScale });
      const late = (r: MatchRecord) => r.timingMs !== undefined && Math.abs(r.timingMs - bias) > correctMs;
      timing = offsets.length ? 1 - [...hit.values()].filter(late).length / offsets.length : undefined;
      for (const [id, r] of hit) {
        const n = byId.get(id)!;
        if (!late(r) || !inBars(n.measure, step.bars)) continue;
        const b = bar(n.measure);
        b.errors += 0.4;
        b[n.hand === 'L' ? 'errorsL' : 'errorsR'] += 0.4;
      }
    }
  }

  const share = all.length ? reached.length / all.length : 0;
  let grade: Grade;
  if (stoppedAt !== undefined && share < 0.75) grade = 'lost';
  else if (notes < LOST_NOTES) grade = 'lost';
  else if (stoppedAt !== undefined || notes < OK_NOTES) grade = 'shaky';
  else if (notes < CLEAN_NOTES || (timing !== undefined && timing < CLEAN_TIMING)) grade = timing !== undefined && timing < 0.4 ? 'shaky' : 'ok';
  else grade = 'clean';

  return {
    grade, notes, timing, stoppedAt,
    pacePct: step.kind === 'notes' ? paceOf(song, step, hit, played) : undefined,
    bars: [...bars.values()].sort((a, b) => a.bar - b.bar),
  };
}

/** The player's own pace in a notes step, as a percentage of the song's tempo (75th percentile of time per beat: mostly without the pauses). */
function paceOf(song: Song, step: LessonStep, hit: Map<string, MatchRecord>, played: PlayedNote[]): number | undefined {
  const chords = groupChords(playableNotes(song, step.hands).filter((n) => inBars(n.measure, step.bars)));
  const at = chords.map((c) => Math.max(...c.map((n) => played[hit.get(`${step.reps - 1}:${n.id}`)?.playedIndex ?? -1]?.onMs ?? NaN)));
  const perBeat: number[] = [];
  for (let i = 1; i < chords.length; i++) {
    const beats = chords[i][0].onsetBeats - chords[i - 1][0].onsetBeats;
    const ms = at[i] - at[i - 1];
    if (beats > 0.01 && Number.isFinite(ms) && ms > 0) perBeat.push(ms / beats);
  }
  if (perBeat.length < 3) return undefined;
  perBeat.sort((a, b) => a - b);
  const slow = perBeat[Math.min(perBeat.length - 1, Math.floor(perBeat.length * 0.75))];
  return Math.round((100 * (60000 / slow)) / song.tempoBpm);
}
