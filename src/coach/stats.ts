// Per-bar, per-hand practice statistics, computed from judged sessions.
import { beatsToMs, playableNotes } from '../core/music';
import type { MatchResultKind, ScoreNote, Session, Song } from '../core/types';

export type HandKey = 'L' | 'R' | 'both';

export type Counts = {
  expected: number;
  correct: number;
  early: number;
  late: number;
  wrong: number;
  missed: number;
  extra: number;
};

export type HandStats = Counts & {
  /** (correct + early + late) / expected, or null when nothing was expected. */
  accuracy: number | null;
  /** Mean timing offset in ms (positive = late / dragging). null when no timing samples. */
  timingMean: number | null;
  timingStd: number | null;
  timingN: number;
  /** Long pauses before notes in this bar (weighted when rolled up over sessions). */
  hesitations: number;
  /** Standard deviation of key velocities. null with fewer than 3 notes. */
  velocityStd: number | null;
};

export type BarStat = {
  measure: number;
  /** All sessions, notes of one hand (or both). Counts are recency-weighted sums. */
  L: HandStats;
  R: HandStats;
  both: HandStats;
  /** Only sessions where that single hand was practised alone. */
  alone: { L: HandStats; R: HandStats };
  /** Only sessions played with both hands, both hands' notes. */
  together: HandStats;
  /** Recency-weighted number of times the player jumped back to this bar. */
  replays: number;
  /** Playable notes in the score for this bar. */
  noteCount: { L: number; R: number };
};

export type SongStats = {
  songId: string;
  sessionsUsed: number;
  lastSessionAt?: string;
  bars: BarStat[];
};

export type StatsOptions = { lastN?: number; decay?: number };

/** A gap counts as a hesitation when longer than this multiple of the expected gap... */
export const HESITATION_RATIO = 1.5;
/** ...and at least this many ms longer, so jitter on short gaps is not flagged. */
export const HESITATION_MIN_EXCESS_MS = 400;
/** In wait mode a pause before a new bar longer than this is a hesitation. */
export const WAIT_PAUSE_MS = 4000;

const emptyCounts = (): Counts => ({ expected: 0, correct: 0, early: 0, late: 0, wrong: 0, missed: 0, extra: 0 });

export function emptyHandStats(): HandStats {
  return { ...emptyCounts(), accuracy: null, timingMean: null, timingStd: null, timingN: 0, hesitations: 0, velocityStd: null };
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const std = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
};

type Raw = Counts & { timings: number[]; velocities: number[]; hesitations: number };
const newRaw = (): Raw => ({ ...emptyCounts(), timings: [], velocities: [], hesitations: 0 });

function finalize(r: Raw): HandStats {
  const hit = r.correct + r.early + r.late;
  return {
    expected: r.expected, correct: r.correct, early: r.early, late: r.late, wrong: r.wrong, missed: r.missed, extra: r.extra,
    accuracy: r.expected > 0 ? hit / r.expected : null,
    timingMean: r.timings.length ? mean(r.timings) : null,
    timingStd: r.timings.length ? std(r.timings) : null,
    timingN: r.timings.length,
    hesitations: r.hesitations,
    velocityStd: r.velocities.length >= 3 ? std(r.velocities) : null,
  };
}

export type SessionBar = { L: HandStats; R: HandStats; both: HandStats; replays: number };

/** Statistics of one session, keyed by bar number. Only bars the session touched are present. */
export function analyzeSession(song: Song, session: Session): Map<number, SessionBar> {
  const noteById = new Map(song.notes.map((n) => [n.id, n]));
  const hands = session.settings.hands;
  const wait = session.settings.mode === 'wait';
  const free = session.settings.mode === 'free';
  let bpm = (song.tempoBpm * session.settings.tempoPct) / 100;
  const raws = new Map<string, Raw>();
  const raw = (measure: number, key: HandKey) => {
    const k = `${measure}:${key}`;
    let r = raws.get(k);
    if (!r) raws.set(k, (r = newRaw()));
    return r;
  };
  const both = (n: ScoreNote, fn: (r: Raw) => void) => { fn(raw(n.measure, n.hand)); fn(raw(n.measure, 'both')); };

  const anchors: { onMs: number; note: ScoreNote }[] = [];
  const extras: number[] = []; // onMs of played notes that matched nothing
  for (const m of session.matches) {
    const note = m.scoreNoteId ? noteById.get(m.scoreNoteId) : undefined;
    const played = m.playedIndex !== undefined ? session.played[m.playedIndex] : undefined;
    if (m.scoreNoteId && !note) continue;
    if (note && (note.tiedFromPrevious || (hands !== 'both' && note.hand !== hands))) continue;
    if (!note || m.result === 'extra') {
      if (played && m.result !== 'missed') extras.push(played.onMs);
      continue;
    }
    const result: MatchResultKind = m.result;
    both(note, (r) => { r.expected++; r[result]++; });
    if (played) {
      both(note, (r) => r.velocities.push(played.velocity));
      if (result !== 'missed' && result !== 'wrong') anchors.push({ onMs: played.onMs, note });
      if (!wait && m.timingMs !== undefined && (result === 'correct' || result === 'early' || result === 'late')) {
        both(note, (r) => r.timings.push(m.timingMs!));
      }
    }
  }
  anchors.sort((a, b) => a.onMs - b.onMs);
  // Follow mode ('free'): no set tempo, so pauses are measured against the player's own tempo,
  // and the gap across a jump is not a hesitation.
  if (free) bpm = playedBpm(anchors) ?? bpm;
  const jumpTimes = free ? (session.jumps ?? []).map((j) => j.atMs) : [];

  for (const ms of extras) {
    let best: { onMs: number; note: ScoreNote } | undefined;
    for (const a of anchors) if (!best || Math.abs(a.onMs - ms) < Math.abs(best.onMs - ms)) best = a;
    if (best) raw(best.note.measure, 'both').extra++;
  }

  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i - 1], b = anchors[i];
    const gap = b.onMs - a.onMs;
    if (wait) {
      if (b.note.measure > a.note.measure && gap > WAIT_PAUSE_MS) both(b.note, (r) => r.hesitations++);
      continue;
    }
    const expectedBeats = b.note.onsetBeats - a.note.onsetBeats;
    if (expectedBeats <= 0.01) continue;
    if (jumpTimes.some((t) => t > a.onMs && t <= b.onMs)) continue;
    const expMs = beatsToMs(expectedBeats, bpm);
    if (gap > HESITATION_RATIO * expMs && gap - expMs > HESITATION_MIN_EXCESS_MS) both(b.note, (r) => r.hesitations++);
  }

  const replays = new Map<number, number>();
  for (const j of session.jumps ?? []) {
    if (j.toMeasure <= j.fromMeasure) replays.set(j.toMeasure, (replays.get(j.toMeasure) ?? 0) + 1);
  }

  const out = new Map<number, SessionBar>();
  const measures = new Set<number>([...replays.keys()]);
  for (const k of raws.keys()) measures.add(Number(k.split(':')[0]));
  for (const m of measures) {
    const get = (k: HandKey) => { const r = raws.get(`${m}:${k}`); return r ? finalize(r) : emptyHandStats(); };
    out.set(m, { L: get('L'), R: get('R'), both: get('both'), replays: replays.get(m) ?? 0 });
  }
  return out;
}

/** The tempo a performance was actually played at: median of gap / score distance between consecutive matched notes. */
function playedBpm(anchors: { onMs: number; note: ScoreNote }[]): number | undefined {
  const r: number[] = [];
  for (let i = 1; i < anchors.length; i++) {
    const db = anchors[i].note.onsetBeats - anchors[i - 1].note.onsetBeats;
    const dt = anchors[i].onMs - anchors[i - 1].onMs;
    if (db > 0.01 && db <= 4 && dt > 0) r.push(dt / db);
  }
  if (!r.length) return undefined;
  r.sort((x, y) => x - y);
  const h = r.length >> 1;
  const mpb = r.length % 2 ? r[h] : (r[h - 1] + r[h]) / 2;
  return 60000 / mpb;
}

/** Weighted combination of hand stats. Counts and hesitations are weighted sums; timing is pooled. */
export function rollupHand(items: { w: number; s: HandStats }[]): HandStats {
  const out = emptyHandStats();
  let timingW = 0, mSum = 0, velW = 0, velSum = 0;
  for (const { w, s } of items) {
    for (const k of ['expected', 'correct', 'early', 'late', 'wrong', 'missed', 'extra', 'hesitations'] as const) out[k] += w * s[k];
    out.timingN += s.timingN;
    if (s.timingMean !== null && s.timingN > 0) { timingW += w * s.timingN; mSum += w * s.timingN * s.timingMean; }
    if (s.velocityStd !== null) { velW += w; velSum += w * s.velocityStd; }
  }
  out.accuracy = out.expected > 0 ? (out.correct + out.early + out.late) / out.expected : null;
  if (timingW > 0) {
    const m = mSum / timingW;
    let v = 0;
    for (const { w, s } of items) {
      if (s.timingMean !== null && s.timingStd !== null && s.timingN > 0) v += w * s.timingN * (s.timingStd ** 2 + (s.timingMean - m) ** 2);
    }
    out.timingMean = m;
    out.timingStd = Math.sqrt(v / timingW);
  }
  out.velocityStd = velW > 0 ? velSum / velW : null;
  return out;
}

/** Sessions for this song, oldest first. */
export function songSessions(song: Song, sessions: Session[]): Session[] {
  return sessions.filter((s) => !s.songId || s.songId === song.id).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/**
 * Roll per-bar statistics up over the last N sessions (default 5), the newest weighing 1,
 * the one before `decay` (default 0.7), and so on.
 */
export function computeBarStats(song: Song, sessions: Session[], opts: StatsOptions = {}): SongStats {
  const lastN = opts.lastN ?? 5;
  const decay = opts.decay ?? 0.7;
  const used = songSessions(song, sessions).slice(-lastN);
  const items = used.map((session, i) => ({
    session,
    w: decay ** (used.length - 1 - i),
    bars: analyzeSession(song, session),
  }));
  const playable = playableNotes(song);
  const bars: BarStat[] = song.measures.map((m) => {
    const pick = (filter: (s: Session) => boolean, key: HandKey) =>
      rollupHand(items.filter((it) => filter(it.session)).flatMap((it) => {
        const b = it.bars.get(m.index);
        return b ? [{ w: it.w, s: b[key] }] : [];
      }));
    const all = () => true;
    return {
      measure: m.index,
      L: pick(all, 'L'),
      R: pick(all, 'R'),
      both: pick(all, 'both'),
      alone: { L: pick((s) => s.settings.hands === 'L', 'L'), R: pick((s) => s.settings.hands === 'R', 'R') },
      together: pick((s) => s.settings.hands === 'both', 'both'),
      replays: items.reduce((a, it) => a + it.w * (it.bars.get(m.index)?.replays ?? 0), 0),
      noteCount: {
        L: playable.filter((n) => n.measure === m.index && n.hand === 'L').length,
        R: playable.filter((n) => n.measure === m.index && n.hand === 'R').length,
      },
    };
  });
  return { songId: song.id, sessionsUsed: used.length, lastSessionAt: used[used.length - 1]?.startedAt, bars };
}

/** Overall accuracy of one session (null if it judged nothing). */
export function sessionAccuracy(song: Song, session: Session): { accuracy: number | null; expected: number } {
  const bars = analyzeSession(song, session);
  const r = rollupHand([...bars.values()].map((b) => ({ w: 1, s: b.both })));
  return { accuracy: r.accuracy, expected: r.expected };
}
