// Follow mode: no Start button. A song-restricted position tracker follows the player anywhere in the
// piece, and each bar is scored retroactively once the player has clearly left it.
//
// Notes are collected into *segments*: runs of continuous playing at one place in the score. A segment
// ends when the tracker reports a jump elsewhere (confirmed on two notes, or flagged by the tracker),
// or after SILENCE_CLOSE_MS without notes. The notes of a segment are aligned to the score with a small
// DP (pitch and order only, tempo-free): match / wrong (substitution) / extra / missed. The start of a
// segment is free, so the notes played before the tracker locked on are placed retroactively; the end is
// pinned near the tracker's position, so on repeated passages the segment lands where the tracker ends up
// (the tracker prefers the continuation of the place it followed so far).
//
// A bar is shown (provisionally) as soon as the player has played into the next bar, and becomes final
// once FREEZE_LOOKAHEAD_NOTES notes of later bars are aligned and the tracker is not torn between two
// equal places (repeats). Final bars anchor the segment: later notes continue from the next bar.
//
// Rhythm is judged against the player's own local tempo: for each matched note a robust line
// (Theil–Sen) is fitted through the matched notes within TIMING_CONTEXT_BEATS, and the note is early /
// late when it deviates by more than TIMING_TOLERANCE_BEATS of a (local) beat.
import { playableNotes } from '../core/music';
import type { HandsSetting, MatchRecord, MatchResultKind, PlayedNote, ScoreNote, SessionJump, Song } from '../core/types';
import { buildIndex } from '../detect/index';
import { createTracker, JUMP_CONFIRM_EVENTS, JUMP_MARGIN_EVENTS, type Tracker, type TrackerOptions, type TrackerResult } from '../detect/tracker';

export { JUMP_CONFIRM_EVENTS, JUMP_MARGIN_EVENTS };

/** Played notes within this many ms of the previous one form one chord (ordered by pitch for the alignment). */
export const CHORD_MS = 90;
/** A segment (and its last bar) is scored after this much silence (see SILENCE_EXTRA_BEATS). */
export const SILENCE_CLOSE_MS = 2000;
/** ...but at least this many beats (at the player's tempo) after the next note was due, for slow playing. */
export const SILENCE_EXTRA_BEATS = 1.5;
/** Upper bound of the silence that closes a segment. */
export const SILENCE_CLOSE_MAX_MS = 8000;
/** A follow session ends after this much silence (used by the UI). */
export const SESSION_END_MS = 20000;
/** A bar is final once this many played chords (or single notes) are aligned to later bars. */
export const FREEZE_LOOKAHEAD_NOTES = 2;
/** First / last bar of a segment: scored only if at least this share of its notes was played. */
export const EDGE_BAR_MIN_COVERAGE = 0.6;
/** Early / late when a note deviates from the local tempo line by more than this share of a beat. */
export const TIMING_TOLERANCE_BEATS = 0.25;
/** Matched notes within this many beats of a note define its local tempo line. */
export const TIMING_CONTEXT_BEATS = 4;
/** Fewer neighbours than this: no timing judgement (the note counts as correct). */
export const TIMING_MIN_NEIGHBOURS = 3;
/** Plausible local tempo range (ms per quarter beat); outside it no timing judgement is made. */
export const MIN_MS_PER_BEAT = 120;
export const MAX_MS_PER_BEAT = 4000;
/** The tracker moving back by at most this many beats is a small correction, not a jump. */
export const CONTINUE_BACK_BEATS = 1.5;
/** ...and moving forward by at most a bar plus this many beats is a continuation. */
export const CONTINUE_FWD_EXTRA_BEATS = 2;
/** The segment end must lie within this many beats of the tracker's position. */
export const END_SLACK_BEATS = 2;
/** More unmatched notes than this at the end of a closed segment are noodling: dropped, not extras. */
export const TRAILING_NOISE_NOTES = 3;
/** Safety valve: freeze bars even while the tracker is ambiguous once a segment has this many open notes. */
export const MAX_OPEN_NOTES = 96;
/** A bar with at least this many notes and (almost) none of them played, between played bars, is a skip (a jump), not misses... */
export const SKIP_MIN_NOTES = 2;
/** ...a bar counts as skipped when less than this share of its notes was played (right or wrong). */
export const SKIP_MAX_COVERAGE = 0.5;
/** A note after a gap this much longer than expected (and at least PAUSE_BEATS beats longer) follows a pause... */
export const PAUSE_MIN_MS = 500;
export const PAUSE_BEATS = 1;
/** ...and a jump is preferably placed right before it. */
const PAUSE_SPLIT_BONUS = 1.5;
/** This many unmatched notes after the last placed note make the follower look for the place they fit. */
export const RELOCATE_TRAILING_NOTES = 3;
/** Places whose alignment scores within this of the best are preferred by continuity (and count as ambiguous). */
export const CHOOSE_TOLERANCE = 1;
/** Unanchored segments up to this many notes are searched against the whole song (repeats). */
export const FULL_SEARCH_MAX_NOTES = 40;
/**
 * The shown position (cursor, "Bar" counter, provisional bars) moves on to the next chord(s) as the
 * player plays on (a played chord matching there), but a move anywhere else (a jump back or ahead, the
 * other copy of a repeated passage) is only shown once at least JUMP_CONFIRM_EVENTS of the latest played
 * chords match consecutive chords there exactly, at one place only, and at least JUMP_MARGIN_EVENTS of
 * them (the first included) could not have been played going on from the shown place. One wrong or extra
 * note therefore never moves the display, and it cannot flip between two places.
 */
/** At most this many of the latest played chords are used to single out the place of a jump. */
export const JUMP_SEARCH_EVENTS = 8;

// Alignment scores (maximised).
const MATCH = 2;
const SUB = -0.5; // wrong pitch in the slot of a score note
const EXTRA = 1;
const MISS = 1;
const DROP = 0.3; // unmatched notes before a free segment start: not scored

export type FollowNoteResult = { scoreNoteId: string; result: MatchResultKind; playedIndex?: number; timingMs?: number };

export type BarPass = {
  /** Final passes: 1, 2, 3… in the order they were scored. Provisional passes: 0. */
  id: number;
  measure: number;
  /** One entry per expected note of the bar (for the hands setting), in score order. */
  notes: FollowNoteResult[];
  /** Played notes that matched nothing, assigned to this bar. */
  extras: number[];
  hits: number; // correct + early + late
  expected: number;
  startMs: number; // first played note of the pass
  endMs: number; // last played note of the pass
  final: boolean;
};

export type FollowPosition = {
  measure: number;
  /** Onset (beats) of the last note the player played at this place. */
  beat: number;
  /** Onset of the next expected chord (undefined at the end of the song). */
  nextBeat?: number;
  /** Pitches of the next expected chord. */
  expected: number[];
};

export type FollowState = {
  /** Final passes in scoring order, then the provisional passes of the open segment. */
  passes: BarPass[];
  position?: FollowPosition;
  /** Version counter: changes whenever passes or position change. */
  version: number;
};

export type Follower = {
  /** Feed a played note-on. `playedIndex` is its index in Session.played (defaults to the arrival count). */
  onNote(n: PlayedNote, playedIndex?: number): FollowState;
  /** Closes the open segment after SILENCE_CLOSE_MS of silence. */
  tick(nowMs: number): FollowState;
  /**
   * The player chose to go on from this bar: what is open is scored, the position moves there, and the next
   * notes are looked for there first (also when the same music stands elsewhere).
   */
  goTo(measure: number): FollowState;
  /** Score everything still open (end of session). */
  finish(): FollowState;
  readonly state: FollowState;
  /** Match records of all final passes, for Session.matches. */
  records(): MatchRecord[];
  /** Jumps between segments (for Session.jumps). */
  jumps(): SessionJump[];
  /** The player's median tempo over the final passes (quarter notes per minute), if known. */
  tempoBpm(): number | undefined;
  /** Time of the last note fed (ms), if any. */
  readonly lastNoteMs: number | undefined;
};

/** What the follower needs from the position tracker for each note. */
export type TrackInfo = Pick<TrackerResult, 'status' | 'beat' | 'measure' | 'ambiguousWith' | 'jumped'>;

export type FollowOptions = {
  hands?: HandsSetting;
  /** Replace the built-in song-restricted tracker (tests). */
  track?: (n: PlayedNote) => TrackInfo;
  tracker?: TrackerOptions;
};

type Played = { note: PlayedNote; idx: number; pause?: boolean }; // pause: played after an unexpected pause
type Op = { p: number; s: number; kind: 'match' | 'sub' | 'extra' | 'miss' | 'drop' }; // p: index into segment notes, s: score index
type Alignment = { score: number; ops: Op[] };
type Segment = {
  notes: Played[]; // open (not yet frozen) notes, arrival order
  anchor?: number; // score index the open notes must continue from (bars before it are final)
  trackBeat?: number; // tracker's latest position for this segment
  ctx: { beat: number; ms: number; idx: number }[]; // matched notes of frozen bars (timing context)
  firstBar?: number;
  lastBar?: number;
  startMs?: number;
  pending?: { beat: number; count: number }; // an unconfirmed jump reported by the tracker
  msPerBeat?: number; // the player's recent tempo
  shift: number; // chosen place minus the tracker's place (another copy of a repeated passage)
};
const newSegment = (): Segment => ({ notes: [], ctx: [], shift: 0 });

/** The position just before the first note at or after the start of a bar; undefined if nothing is played from there on. */
export function positionAtBar(song: Song, hands: HandsSetting, measure: number): FollowPosition | undefined {
  const notes = playableNotes(song, hands).filter((n) => n.measure >= measure);
  if (!notes.length) return undefined;
  const beat = Math.min(...notes.map((n) => n.onsetBeats));
  const chord = notes.filter((n) => n.onsetBeats - beat < 1e-6);
  return { measure: chord[0].measure, beat, nextBeat: beat, expected: [...new Set(chord.map((n) => n.pitch))].sort((a, b) => a - b) };
}

export function createFollower(song: Song, opts: FollowOptions = {}): Follower {
  const hands = opts.hands ?? 'both';
  const S: ScoreNote[] = [...playableNotes(song, hands)].sort((a, b) => a.onsetBeats - b.onsetBeats || a.pitch - b.pitch);
  const maxBarBeats = Math.max(4, ...song.measures.map((m) => m.lengthBeats));
  const barNotes = new Map<number, number[]>();
  S.forEach((n, i) => {
    const l = barNotes.get(n.measure);
    if (l) l.push(i); else barNotes.set(n.measure, [i]);
  });

  // Score chords (distinct onsets) and, for repeated bars, the chords that are the same music elsewhere.
  const onsets: number[] = [];
  const chordOfS: number[] = [];
  for (const n of S) {
    if (!onsets.length || n.onsetBeats - onsets[onsets.length - 1] > 1e-6) onsets.push(n.onsetBeats);
    chordOfS.push(onsets.length - 1);
  }
  const chordPitches: Set<number>[] = onsets.map(() => new Set());
  const chordMeasure: number[] = onsets.map(() => 0);
  S.forEach((n, i) => { chordPitches[chordOfS[i]].add(n.pitch); chordMeasure[chordOfS[i]] = n.measure; });
  const barStart = new Map(song.measures.map((m) => [m.index, m.startBeats]));
  const barKey = new Map<number, string>();
  for (const [m, idx] of barNotes) barKey.set(m, idx.map((i) => `${S[i].pitch}@${(S[i].onsetBeats - (barStart.get(m) ?? 0)).toFixed(3)}`).join(','));
  const equivChords: number[][] = onsets.map((on, c) => {
    const key = barKey.get(chordMeasure[c]);
    const off = (on - (barStart.get(chordMeasure[c]) ?? 0)).toFixed(3);
    const out: number[] = [];
    onsets.forEach((on2, c2) => {
      if (c2 === c || (barKey.get(chordMeasure[c2]) === key && (on2 - (barStart.get(chordMeasure[c2]) ?? 0)).toFixed(3) === off)) out.push(c2);
    });
    return out;
  });
  /** Last score chord at or before `beat` (-1 before the first). */
  const chordAtBeat = (beat: number) => {
    let lo = 0, hi = onsets.length - 1, r = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (onsets[mid] <= beat + 1e-6) { r = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return r;
  };

  let track = opts.track;
  let resetTrack = () => {};
  if (!track) {
    const tracker: Tracker = createTracker(buildIndex([song]), { stickyReport: false, ...opts.tracker, songId: song.id, hands: hands === 'both' ? undefined : hands });
    track = (n) => tracker.onNote(n);
    resetTrack = () => tracker.reset();
  }

  const finals: BarPass[] = [];
  const segments: { firstBar: number; lastBar: number; startMs: number }[] = [];
  let seg: Segment = newSegment();
  let provisional: BarPass[] = [];
  let position: FollowPosition | undefined; // shown (see JUMP_CONFIRM_EVENTS)
  let here: FollowPosition | undefined; // the alignment's own place: used for the timing of pauses and silences
  let version = 0;
  let count = 0;
  let lastNoteMs: number | undefined;
  let nextId = 1;
  let state: FollowState = { passes: [], version: 0 };
  // The shown place (see JUMP_CONFIRM_EVENTS): its chord, the played chord count and time when it was last
  // confirmed, and whether it is locked on (moves are free until the player is followed for a few chords).
  // ev: the last shown place reached on clear evidence (two matching chords in a row, or a confirmed jump);
  // a jump is looked for in the chords played since then.
  let shown: { chord: number; event: number; ms: number; locked: boolean; ev: { chord: number; ms: number } } | undefined;
  // The bar the player chose (see goTo), until a bar has been scored from there.
  let goal: { measure: number; chord: number; event: number; finals: number } | undefined;
  let eventNo = 0; // played chords (notes within CHORD_MS of the previous one are one chord)
  const recent: PlayedNote[] = []; // the latest played notes, for jumpPlace

  const publish = () => {
    version++;
    state = { passes: [...finals, ...provisional], position, version };
    return state;
  };

  /** Segment notes in alignment order: arrival order, chords (within CHORD_MS) sorted by pitch. */
  const ordered = (notes: Played[]): Played[] => {
    const out: Played[] = [];
    let group: Played[] = [];
    const flush = () => {
      group.sort((a, b) => a.note.pitch - b.note.pitch);
      out.push(...group);
      group = [];
    };
    for (const p of [...notes].sort((a, b) => a.note.onMs - b.note.onMs)) {
      if (group.length && p.note.onMs - group[group.length - 1].note.onMs > CHORD_MS) flush();
      group.push(p);
    }
    flush();
    return out;
  };

  const firstIdxAfterBeat = (beat: number) => {
    let i = 0;
    while (i < S.length && S[i].onsetBeats <= beat + 1e-6) i++;
    return i;
  };

  type Dp = { D: Float64Array; B: Uint8Array; W: number; n: number; m: number; lo: number };
  /** DP of P against S[lo, hi). Anchored: start at lo. Free: start anywhere (leading notes dropped). */
  const dp = (P: Played[], lo: number, hi: number, free: boolean): Dp => {
    const n = P.length;
    const m = hi - lo;
    const W = m + 1;
    const D = new Float64Array((n + 1) * W);
    const B = new Uint8Array((n + 1) * W); // 0 start, 1 diag, 2 up (extra), 3 left (miss), 4 swap
    for (let j = 0; j <= m; j++) { D[j] = free ? 0 : -MISS * j; B[j] = free || j === 0 ? 0 : 3; }
    for (let i = 1; i <= n; i++) {
      const pitch = P[i - 1].note.pitch;
      const row = i * W, prev = (i - 1) * W;
      D[row] = free ? -DROP * i : -EXTRA * i;
      B[row] = free ? 0 : 2;
      for (let j = 1; j <= m; j++) {
        let best = D[prev + j - 1] + (S[lo + j - 1].pitch === pitch ? MATCH : SUB), b = 1;
        const up = D[prev + j] - EXTRA;
        if (up > best) { best = up; b = 2; }
        const left = D[row + j - 1] - MISS;
        if (left >= best) { best = left; b = 3; } // on ties: place the note early, misses later (the last chord may be incomplete)
        // two notes of one chord played in the other order
        if (i >= 2 && j >= 2 && pitch === S[lo + j - 2].pitch && P[i - 2].note.pitch === S[lo + j - 1].pitch && pitch !== P[i - 2].note.pitch
          && Math.abs(S[lo + j - 1].onsetBeats - S[lo + j - 2].onsetBeats) < 0.01) {
          const sw = D[(i - 2) * W + j - 2] + 2 * MATCH;
          if (sw > best) { best = sw; b = 4; }
        }
        if (free && -DROP * i > best) { best = -DROP * i; b = 0; }
        D[row + j] = best; B[row + j] = b;
      }
    }
    return { D, B, W, n, m, lo };
  };

  const trace = (d: Dp, P: Played[], jEnd: number): Alignment => {
    const { B, W, lo } = d;
    const ops: Op[] = [];
    let i = d.n, j = jEnd;
    while (i > 0 || j > 0) {
      const b = B[i * W + j];
      if (b === 0) {
        for (let k = i - 1; k >= 0; k--) ops.push({ p: k, s: -1, kind: 'drop' });
        break;
      }
      if (b === 4) {
        ops.push({ p: i - 2, s: lo + j - 1, kind: 'match' }, { p: i - 1, s: lo + j - 2, kind: 'match' });
        i -= 2; j -= 2;
      } else if (b === 1) {
        ops.push({ p: i - 1, s: lo + j - 1, kind: S[lo + j - 1].pitch === P[i - 1].note.pitch ? 'match' : 'sub' });
        i--; j--;
      } else if (b === 2) {
        ops.push({ p: i - 1, s: -1, kind: 'extra' });
        i--;
      } else {
        ops.push({ p: -1, s: lo + j - 1, kind: 'miss' });
        j--;
      }
    }
    ops.reverse();
    return { score: d.D[d.n * W + jEnd], ops };
  };

  /** Best end column of a DP whose last score note lies within END_SLACK_BEATS of `endBeat` (any end if undefined). */
  const bestEnd = (d: Dp, endBeat: number | undefined, after = false): number => {
    let jEnd = -1;
    for (let j = 0; j <= d.m; j++) {
      if (endBeat !== undefined) {
        if (j === 0) continue;
        const on = S[d.lo + j - 1].onsetBeats;
        if (on < endBeat - END_SLACK_BEATS - 1e-6 || (!after && on > endBeat + END_SLACK_BEATS + 1e-6)) continue;
      }
      if (jEnd < 0 || d.D[d.n * d.W + j] > d.D[d.n * d.W + jEnd] + 1e-9) jEnd = j;
    }
    return jEnd;
  };

  /**
   * Align played notes P (alignment order) to the score. Anchored: start at score index `anchor`, free end.
   * Free: start anywhere; the end must lie within END_SLACK_BEATS of `endBeat` (when given), or with
   * `after`, anywhere from there on (the old place continued).
   */
  const align = (P: Played[], anchor: number | undefined, endBeat: number | undefined, after = false): Alignment => {
    const n = P.length;
    if (!n) return { score: 0, ops: [] };
    let lo: number, hi: number;
    if (anchor !== undefined) {
      lo = anchor;
      hi = Math.min(S.length, lo + 2 * n + 16);
    } else if (after && endBeat !== undefined) {
      lo = Math.max(0, firstIdxAfterBeat(endBeat - END_SLACK_BEATS) - (2 * n + 16));
      hi = Math.min(S.length, firstIdxAfterBeat(endBeat) + 2 * n + 16);
    } else {
      hi = endBeat === undefined ? S.length : Math.min(S.length, firstIdxAfterBeat(endBeat + END_SLACK_BEATS));
      lo = Math.max(0, hi - (2 * n + 16));
    }
    const d = dp(P, lo, hi, anchor === undefined);
    const jEnd = bestEnd(d, anchor === undefined ? endBeat : undefined, after);
    if (jEnd < 0) return { score: -DROP * n, ops: P.map((_, p) => ({ p, s: -1, kind: 'drop' as const })) };
    return trace(d, P, jEnd);
  };

  /**
   * Where in the song do the open notes of an unanchored segment fit best? Among equally good places
   * prefer: the continuation of the previous segment, then the nearest replay before it, then the
   * tracker's place, then the earliest. Returns the chosen end beat and whether other places tie.
   */
  const chooseEnd = (P: Played[], trackBeat: number): { endBeat: number; tied: boolean; score: number } | undefined => {
    if (!P.length || P.length > FULL_SEARCH_MAX_NOTES) return undefined;
    const d = dp(P, 0, S.length, true);
    let best = -Infinity;
    for (let j = 1; j <= d.m; j++) best = Math.max(best, d.D[d.n * d.W + j]);
    if (!Number.isFinite(best)) return undefined;
    const prevLast = segments.length ? segments[segments.length - 1].lastBar : undefined;
    const cands: { j: number; endBeat: number; startBar: number; rank: number; score: number }[] = [];
    for (let j = 1; j <= d.m; j++) {
      const sc = d.D[d.n * d.W + j];
      if (sc < best - CHOOSE_TOLERANCE - 1e-6) continue;
      // local maxima only (the same place with one more miss at the end is not another place)
      if (j < d.m && d.D[d.n * d.W + j + 1] > sc) continue;
      if (j > 1 && d.D[d.n * d.W + j - 1] >= sc && Math.abs(S[j - 2].onsetBeats - S[j - 1].onsetBeats) < 0.01) continue;
      const al = trace(d, P, j);
      const first = al.ops.find((o) => o.kind === 'match' || o.kind === 'sub');
      if (!first) continue;
      const startBar = S[first.s].measure;
      const endBeat = S[j - 1].onsetBeats;
      let rank: number;
      if (goal && startBar === goal.measure) rank = -1;
      else if (prevLast !== undefined && startBar === prevLast + 1) rank = 0;
      else if (prevLast !== undefined && startBar <= prevLast) rank = 1 + (prevLast - startBar) / 1e4;
      else if (Math.abs(endBeat - trackBeat) <= END_SLACK_BEATS) rank = 2;
      else rank = 3;
      cands.push({ j, endBeat, startBar, rank, score: sc });
    }
    if (!cands.length) return undefined;
    // the best place wins; places within CHOOSE_TOLERANCE of it are preferred by rank
    cands.sort((a, b) => a.rank - b.rank || b.score - a.score || a.endBeat - b.endBeat);
    const bestPlace = cands.filter((c) => c.score >= best - 1e-6).sort((a, b) => a.rank - b.rank || a.endBeat - b.endBeat)[0];
    const pick = cands[0].rank < 3 ? cands[0] : bestPlace;
    const chosen = pick.rank < 0 && pick.score >= best - 1e-6;
    const tied = !chosen && cands.some((c) => Math.abs(c.endBeat - pick.endBeat) > 0.75);
    return { endBeat: pick.endBeat, tied, score: best };
  };

  /** Bar of every op (extras take the bar of the previous placed note, else the next one). */
  const barsOfOps = (ops: Op[]): (number | undefined)[] => {
    const out: (number | undefined)[] = ops.map((o) => (o.s >= 0 ? S[o.s].measure : undefined));
    let last: number | undefined;
    for (let k = 0; k < ops.length; k++) {
      if (out[k] !== undefined) last = out[k];
      else if (ops[k].kind === 'extra') out[k] = last;
    }
    let next: number | undefined;
    for (let k = ops.length - 1; k >= 0; k--) {
      if (ops[k].s >= 0) next = out[k];
      else if (ops[k].kind === 'extra' && out[k] === undefined) out[k] = next;
    }
    return out;
  };

  /** Theil–Sen line through the neighbours of `beat`; returns the deviation in ms and ms per beat. */
  const timingOf = (beat: number, ms: number, pts: { beat: number; ms: number }[]): { dev: number; mpb: number } | undefined => {
    const nb = pts.filter((q) => Math.abs(q.beat - beat) <= TIMING_CONTEXT_BEATS && Math.abs(q.beat - beat) > 0.01);
    if (nb.length < TIMING_MIN_NEIGHBOURS) return undefined;
    const slopes: number[] = [];
    for (let a = 0; a < nb.length; a++) {
      for (let b = a + 1; b < nb.length; b++) {
        const db = nb[b].beat - nb[a].beat;
        if (Math.abs(db) > 0.01) slopes.push((nb[b].ms - nb[a].ms) / db);
      }
    }
    if (!slopes.length) return undefined;
    const mpb = median(slopes);
    if (!(mpb >= MIN_MS_PER_BEAT && mpb <= MAX_MS_PER_BEAT)) return undefined;
    const icpt = median(nb.map((q) => q.ms - mpb * q.beat));
    return { dev: ms - (icpt + mpb * beat), mpb };
  };

  type BarBuild = { measure: number; notes: Map<number, { p: Played; kind: 'match' | 'sub' }>; extras: Played[]; touched: Played[] };

  /**
   * Turn an alignment into per-bar passes. `closing`: the segment ended, so its last bar is scored too.
   * Returns the passes of the bars that are left (and, when closing, all bars), plus the bars' order.
   */
  const buildBars = (P: Played[], al: Alignment) => {
    const bars = barsOfOps(al.ops);
    const order: number[] = [];
    const byBar = new Map<number, BarBuild>();
    const get = (m: number) => {
      let b = byBar.get(m);
      if (!b) { b = { measure: m, notes: new Map(), extras: [], touched: [] }; byBar.set(m, b); order.push(m); }
      return b;
    };
    al.ops.forEach((o, k) => {
      const m = bars[k];
      if (m === undefined) return;
      const b = get(m);
      if (o.kind === 'match' || o.kind === 'sub') { b.notes.set(o.s, { p: P[o.p], kind: o.kind }); b.touched.push(P[o.p]); }
      else if (o.kind === 'extra') { b.extras.push(P[o.p]); b.touched.push(P[o.p]); }
    });
    return { order, byBar, bars };
  };

  const coverage = (b: BarBuild) => {
    const exp = barNotes.get(b.measure)?.length ?? 0;
    let hit = 0;
    for (const v of b.notes.values()) if (v.kind === 'match') hit++;
    return exp ? hit / exp : 0;
  };

  /**
   * `from` / `to`: at the start (end) of a segment, the score notes before the first (after the last)
   * played note are not part of the pass: where exactly the player started (stopped) is unknown.
   */
  const makePass = (b: BarBuild, pts: { beat: number; ms: number }[], final: boolean, fallbackMs: number, from = -Infinity, to = Infinity): BarPass => {
    const notes: FollowNoteResult[] = [];
    let hits = 0;
    for (const si of barNotes.get(b.measure) ?? []) {
      if (si < from || si > to) continue;
      const sn = S[si];
      const got = b.notes.get(si);
      if (!got) { notes.push({ scoreNoteId: sn.id, result: 'missed' }); continue; }
      if (got.kind === 'sub') { notes.push({ scoreNoteId: sn.id, result: 'wrong', playedIndex: got.p.idx }); continue; }
      const t = timingOf(sn.onsetBeats, got.p.note.onMs, pts);
      let result: MatchResultKind = 'correct';
      if (t && Math.abs(t.dev) > TIMING_TOLERANCE_BEATS * t.mpb) result = t.dev < 0 ? 'early' : 'late';
      hits++;
      notes.push({ scoreNoteId: sn.id, result, playedIndex: got.p.idx, timingMs: t ? Math.round(t.dev) : undefined });
    }
    const times = b.touched.map((p) => p.note.onMs);
    return {
      id: final ? nextId++ : 0,
      measure: b.measure,
      notes,
      extras: b.extras.map((p) => p.idx),
      hits,
      expected: notes.length,
      startMs: times.length ? Math.min(...times) : fallbackMs,
      endMs: times.length ? Math.max(...times) : fallbackMs,
      final,
    };
  };

  const pointsOf = (P: Played[], al: Alignment) => {
    const pts = seg.ctx.map((c) => ({ beat: c.beat, ms: c.ms }));
    for (const o of al.ops) if (o.kind === 'match') pts.push({ beat: S[o.s].onsetBeats, ms: P[o.p].note.onMs });
    return pts;
  };

  const noteSegmentBars = (m: number, startMs: number) => {
    seg.firstBar ??= m;
    seg.startMs ??= startMs;
    seg.lastBar = m;
  };

  const pinOf = (s: Segment) => (s.trackBeat === undefined ? undefined : s.trackBeat + s.shift);
  const isPlaced = (o: Op) => o.kind === 'match' || o.kind === 'sub';
  /** Does P[k] start a chord (or single note) played after a pause? */
  const pauseAt = (P: Played[], k: number) => k > 0 && k < P.length && !!P[k].pause && (!P[k - 1].pause || P[k].note.onMs - P[k - 1].note.onMs > CHORD_MS);

  /** Score every bar of the open segment (its end pinned near `pin`) and start a fresh, empty segment. */
  const closeSegment = (pin = pinOf(seg)) => {
    const P = ordered(seg.notes);
    const tracked = pin !== undefined || seg.anchor !== undefined;
    if (P.length && tracked) {
      const al = align(P, seg.anchor, seg.anchor === undefined ? pin : undefined);
      // trailing noodling: a long run of unmatched notes after the last placed note is dropped
      let lastPlaced = -1;
      al.ops.forEach((o, k) => { if (isPlaced(o)) lastPlaced = k; });
      const trailing = al.ops.slice(lastPlaced + 1).filter((o) => o.kind === 'extra').length;
      if (trailing > TRAILING_NOISE_NOTES) al.ops = al.ops.filter((o, k) => k <= lastPlaced || o.kind !== 'extra');
      // misses after the last played note are not part of this pass (handled by the coverage rule)
      while (al.ops.length && al.ops[al.ops.length - 1].kind === 'miss') al.ops.pop();
      const { order, byBar } = buildBars(P, al);
      const pts = pointsOf(P, al);
      const placedS = al.ops.filter(isPlaced).map((o) => o.s);
      const firstS = seg.anchor === undefined && placedS.length ? Math.min(...placedS) : -Infinity;
      const lastS = placedS.length ? Math.max(...placedS) : Infinity;
      order.forEach((m, k) => {
        const b = byBar.get(m)!;
        if (!b.touched.length) return; // a skipped bar: not part of the pass
        const edge = (k === 0 && seg.anchor === undefined) || k === order.length - 1;
        if (edge && coverage(b) < EDGE_BAR_MIN_COVERAGE) return;
        const pass = makePass(b, pts, true, P[P.length - 1].note.onMs, firstS, lastS);
        finals.push(pass);
        noteSegmentBars(m, pass.startMs);
      });
    }
    if (seg.firstBar !== undefined && seg.lastBar !== undefined) segments.push({ firstBar: seg.firstBar, lastBar: seg.lastBar, startMs: seg.startMs ?? 0 });
    seg = newSegment();
    provisional = [];
  };

  /**
   * A bar (of at least SKIP_MIN_NOTES notes) of which less than SKIP_MAX_COVERAGE was played, between
   * placed notes of other bars, means the player skipped ahead or went back to an earlier copy of the
   * music: split there. Returns the index (alignment order) of the first note of the new part and the
   * beat of the last placed note before it.
   */
  const findSkip = (P: Played[], al: Alignment, bars: (number | undefined)[]): { at: number; pin?: number } | undefined => {
    const placed = new Map<number, number>();
    al.ops.forEach((o, k) => { if (isPlaced(o)) placed.set(bars[k]!, (placed.get(bars[k]!) ?? 0) + 1); });
    const skipped = (m: number) => {
      const exp = barNotes.get(m)?.length ?? 0;
      return exp >= SKIP_MIN_NOTES && (placed.get(m) ?? 0) / exp < SKIP_MAX_COVERAGE;
    };
    let lastPlacedS = -1; // last placed note before the candidate skipped bar
    let before = seg.anchor !== undefined;
    for (let k = 0; k < al.ops.length; k++) {
      const m = bars[k];
      if (m === undefined || !skipped(m) || !before) {
        if (isPlaced(al.ops[k]) && m !== undefined && !skipped(m)) { lastPlacedS = al.ops[k].s; before = true; }
        continue;
      }
      // a skipped bar: is there a placed note in a later bar?
      let later = false;
      for (let q = k + 1; q < al.ops.length; q++) if (isPlaced(al.ops[q]) && (bars[q] ?? 0) > m) { later = true; break; }
      if (!later) return undefined;
      let at = -1;
      for (let q = k; q < al.ops.length; q++) if (al.ops[q].p >= 0) { at = al.ops[q].p; break; }
      if (at < 0) return undefined;
      // a pause close by is the more likely place of the jump
      let best = -1;
      for (let q = Math.max(1, at - 4); q <= Math.min(P.length - 1, at + 4); q++) if (pauseAt(P, q) && (best < 0 || Math.abs(q - at) < Math.abs(best - at))) best = q;
      if (best >= 0 && best !== at) {
        at = best;
        lastPlacedS = -1;
        for (const o of al.ops) if (isPlaced(o) && o.p < at) lastPlacedS = o.s;
      }
      return { at, pin: lastPlacedS >= 0 ? S[lastPlacedS].onsetBeats : undefined };
    }
    return undefined;
  };

  /** Played chords (notes within CHORD_MS of the previous one) of P, as indices into P. */
  const playedChords = (P: Played[]): number[][] => {
    const groups: number[][] = [];
    let maxMs = -Infinity;
    P.forEach((pl, k) => {
      if (!groups.length || pl.note.onMs - maxMs > CHORD_MS) groups.push([]);
      groups[groups.length - 1].push(k);
      maxMs = Math.max(maxMs, pl.note.onMs);
    });
    return groups;
  };
  const opsByNote = (P: Played[], al: Alignment) => {
    const opOf: (Op | undefined)[] = new Array(P.length);
    for (const o of al.ops) if (o.p >= 0) opOf[o.p] = o;
    return opOf;
  };

  /**
   * The trailing run of played chords (all played after `afterMs`) whose notes all match, chord after
   * chord, consecutive score chords: its length, its last score chord and the pitches of each played chord.
   */
  const trailingRun = (P: Played[], al: Alignment | undefined, afterMs: number): { n: number; end: number; pitches: number[][] } => {
    const none = { n: 0, end: -1, pitches: [] };
    if (!al || !P.length) return none;
    const opOf = opsByNote(P, al);
    const groups = playedChords(P);
    let n = 0, end = -1, nextLo = Infinity;
    const pitches: number[][] = [];
    for (let g = groups.length - 1; g >= 0; g--) {
      const ks = groups[g];
      if (ks.some((k) => P[k].note.onMs <= afterMs)) break;
      let lo = Infinity, hi = -Infinity;
      if (!ks.every((k) => opOf[k]?.kind === 'match')) break;
      for (const k of ks) { const c = chordOfS[opOf[k]!.s]; lo = Math.min(lo, c); hi = Math.max(hi, c); }
      if (hi - lo > 1 || (n > 0 && hi !== nextLo - 1)) break; // (a fast pair of chords may merge into one played chord)
      if (n === 0) end = hi;
      n++;
      nextLo = lo;
      pitches.unshift(ks.map((k) => P[k].note.pitch));
    }
    return n ? { n, end, pitches } : none;
  };

  /** Score chords matched by notes of the latest played chord. */
  const latestMatches = (P: Played[], al: Alignment | undefined): Set<number> => {
    const out = new Set<number>();
    if (!al || !P.length) return out;
    let k = P.length - 1;
    let minMs = P[k].note.onMs;
    while (k > 0 && minMs - P[k - 1].note.onMs <= CHORD_MS) { k--; minMs = Math.min(minMs, P[k].note.onMs); }
    for (const o of al.ops) if (o.p >= k && o.kind === 'match') out.add(chordOfS[o.s]);
    return out;
  };

  /**
   * How many of the played chords fit, in order, the chords right after `chord` (or a copy of it), as the
   * player would have played them going on from there (a wrong or extra chord, or one missed score chord,
   * in between)?
   */
  const continuationFit = (pitches: number[][], chord: number) => continuationFlags(pitches, chord).filter(Boolean).length;
  /** Which of the played chords fit (see continuationFit), for the copy of `chord` they fit best. */
  const continuationFlags = (pitches: number[][], chord: number): boolean[] => {
    let best: boolean[] = pitches.map(() => false), bestN = 0;
    const fits = (ps: number[], at: number) => at < onsets.length && ps.every((p) => chordPitches[at].has(p));
    for (const e of equivChords[chord]) {
      let c = e + 1, n = 0;
      const flags = pitches.map((ps) => {
        if (fits(ps, c)) { c++; n++; return true; }
        if (fits(ps, c + 1)) { c += 2; n++; return true; }
        return false;
      });
      if (n > bestN) { best = flags; bestN = n; }
    }
    return best;
  };

  /**
   * Where the chords played since the last clearly reached place (at least JUMP_CONFIRM_EVENTS, at most JUMP_SEARCH_EVENTS of the
   * latest) match consecutive score chords exactly, at one place only (copies of a repeated passage count as
   * one place), not as a continuation of the shown place. Prefers `raw` among copies, then the nearest
   * copy before the shown place.
   */
  const jumpPlace = (raw: number): number | undefined => {
    if (!shown) return undefined;
    const { ms: afterMs, chord: from } = shown.ev;
    const ev: number[][] = [];
    let maxMs = -Infinity;
    for (const n of recent) {
      if (n.onMs <= afterMs) continue;
      if (!ev.length || n.onMs - maxMs > CHORD_MS) ev.push([]);
      ev[ev.length - 1].push(n.pitch);
      maxMs = Math.max(maxMs, n.onMs);
    }
    const cs = shown.chord;
    // which of these chords the player could have played going on from that place
    const cont = continuationFlags(ev, from);
    for (let k = JUMP_CONFIRM_EVENTS; k <= Math.min(ev.length, JUMP_SEARCH_EVENTS); k++) {
      const last = ev.slice(-k);
      // (the first of them must not be one the player could have played going on: that is where the jump starts)
      if (cont[ev.length - k] || k - cont.slice(-k).filter(Boolean).length < JUMP_MARGIN_EVENTS) continue;
      const ends: number[] = [];
      for (let c = k - 1; c < onsets.length; c++) {
        let ok = true;
        for (let i = 0; i < k && ok; i++) ok = last[k - 1 - i].every((p) => chordPitches[c - i].has(p));
        if (ok) ends.push(c);
      }
      if (!ends.length) return undefined; // more chords will not help
      if (!ends.every((c) => equivChords[ends[0]].includes(c))) continue; // several places: wait for more
      if (ends.includes(raw)) return raw;
      const before = ends.filter((c) => c <= cs);
      return before.length ? before[before.length - 1] : ends[0];
    }
    return undefined;
  };

  /**
   * Decide the shown chord from the aligned ("raw") chord: see JUMP_CONFIRM_EVENTS. Returns the shown chord
   * and whether it is held back from the raw one.
   */
  const holdChord = (P: Played[], al: Alignment | undefined, raw: number): { chord: number; holding: boolean } | undefined => {
    if (raw < 0) return shown ? { chord: shown.chord, holding: false } : undefined;
    const lastMs = P.length ? P[P.length - 1].note.onMs : (lastNoteMs ?? 0);
    const accept = (c: number, locked: boolean, clear = true) => {
      // event / ms: when the place was reached (chords played without moving on, e.g. wrong notes, still count)
      if (shown && shown.chord === c) shown = { ...shown, locked: shown.locked || locked };
      else shown = { chord: c, event: eventNo, ms: lastMs, locked, ev: clear || !shown ? { chord: c, ms: lastMs } : shown.ev };
      return { chord: c, holding: !equivChords[raw].includes(c) };
    };
    if (!shown || !shown.locked) {
      // still locking on: follow the alignment freely until it has matched a few chords in a row
      const all = trailingRun(P, al, -Infinity);
      // (a wrong first note does not lead away from the bar the player chose)
      if (goal && !shown && all.n < JUMP_CONFIRM_EVENTS && (raw < goal.chord || raw > goal.chord + eventNo - goal.event)) return undefined;
      return accept(raw, all.n >= JUMP_CONFIRM_EVENTS && all.end === raw);
    }
    const cs = shown.chord;
    const run = trailingRun(P, al, shown.ms);
    const runN = run.end === raw ? run.n : 0;
    // playing on: at most one score chord per played chord since the shown place was reached (not counting
    // late notes of the shown chord itself), plus one skipped chord once two chords in a row match
    let late = 0;
    if (al) {
      const opOf = opsByNote(P, al);
      for (const g of playedChords(P)) {
        if (g.every((k) => P[k].note.onMs > shown!.ms && opOf[k]?.kind === 'match' && chordOfS[opOf[k]!.s] === cs)) late++;
      }
    }
    const lim = Math.max(0, eventNo - shown.event - late) + (runN >= 2 ? 1 : 0);
    const fits = (x: number, e: number) => {
      const d = x - e;
      return (d >= 0 && d <= lim) || (d === -1 && chordMeasure[x] === chordMeasure[e]); // or a small correction within the bar
    };
    // playing on: only when a note of the latest played chord matches there (a wrong note does not move it on)
    const hit = latestMatches(P, al);
    const onTo = (x: number) => {
      const correction = x === cs - 1 && chordMeasure[x] === chordMeasure[cs];
      return equivChords[cs].includes(x) || correction || equivChords[x].some((c) => hit.has(c)) ? accept(x, true, runN >= 2) : undefined;
    };
    let r: { chord: number; holding: boolean } | undefined;
    if (fits(raw, cs) && (r = onTo(raw))) return r;
    // the same music right after the shown place: stay on the shown copy of a repeated passage
    for (const x of equivChords[raw]) if (x !== raw && fits(x, cs) && (r = onTo(x))) return r;
    // the continuation of another copy of the shown bar (the alignment settled on that copy)
    for (const e of equivChords[cs]) if (e !== cs && fits(raw, e) && (r = onTo(raw))) return r;
    // anywhere else: only on clear evidence
    if (runN >= JUMP_CONFIRM_EVENTS && runN - continuationFit(run.pitches, cs) >= JUMP_MARGIN_EVENTS) return accept(raw, true);
    // the alignment has not moved there yet, but the last chords single out one place
    const j = jumpPlace(raw);
    if (j !== undefined) return accept(j, true);
    return { chord: cs, holding: !equivChords[raw].includes(cs) };
  };

  /** Re-align the open segment: freeze bars that are final, show the left ones provisionally. */
  const refresh = (trackerAmbiguous: boolean, depth = 0) => {
    provisional = [];
    const P = ordered(seg.notes);
    let tied = trackerAmbiguous;
    if (seg.anchor === undefined && seg.trackBeat !== undefined) {
      const c = chooseEnd(P, seg.trackBeat);
      if (c) {
        seg.shift = c.endBeat - seg.trackBeat;
        tied = c.tied;
      }
    }
    const pin = pinOf(seg);
    const tracked = pin !== undefined || seg.anchor !== undefined;
    if (!P.length || !tracked) {
      const c = pin !== undefined ? chordAtBeat(pin) : -1;
      if (c >= 0) here = positionAtChord(c);
      const h = pin !== undefined ? holdChord(P, undefined, c) : undefined;
      if (h) position = positionAtChord(h.chord);
      return;
    }
    const al = align(P, seg.anchor, seg.anchor === undefined ? pin : undefined);
    const { order, byBar, bars } = buildBars(P, al);
    const skip = depth < 2 ? findSkip(P, al, bars) : undefined;
    if (skip) {
      const after = new Set(P.slice(skip.at).map((p) => p.idx));
      const rest = seg.notes.filter((p) => after.has(p.idx));
      const trackBeat = seg.trackBeat;
      seg.notes = seg.notes.filter((p) => !after.has(p.idx));
      const keepAnchor = seg.anchor !== undefined && !seg.notes.length;
      if (keepAnchor) {
        // nothing open before the gap: the frozen bars end the old segment
        closeSegment(undefined);
      } else closeSegment(skip.pin ?? pin);
      seg = { ...newSegment(), notes: rest, trackBeat };
      refresh(trackerAmbiguous, depth + 1);
      return;
    }
    // played notes aligned to bars after each bar
    // several unmatched notes after the last placed one: the player is somewhere else
    if (depth < 2) {
      let lastPlacedK = -1;
      al.ops.forEach((o, k) => { if (isPlaced(o)) lastPlacedK = k; });
      const trailing = al.ops.slice(lastPlacedK + 1).filter((o) => o.kind === 'extra').map((o) => P[o.p]);
      if (trailing.length >= RELOCATE_TRAILING_NOTES) {
        const c = chooseEnd(trailing, pin ?? 0);
        if (c && c.score >= MATCH * (trailing.length - 1)) {
          const before = seg.notes.length;
          handleJump(c.endBeat);
          if (seg.notes.length !== before || seg.trackBeat === c.endBeat) {
            refresh(trackerAmbiguous, depth + 1);
            return;
          }
        }
      }
    }
    // chords (played within CHORD_MS) placed in later bars than each bar: the last chord may still be incomplete
    const placedAfter = new Map<number, number>();
    for (const m of order) {
      const times = al.ops.flatMap((o, k) => (isPlaced(o) && (bars[k] ?? -Infinity) > m ? [P[o.p].note.onMs] : [])).sort((a, b) => a - b);
      let c = 0, t0 = -Infinity;
      for (const t of times) if (t - t0 > CHORD_MS) { c++; t0 = t; }
      placedAfter.set(m, c);
    }
    // the shown position: the last placed note, unless that is not (yet) a believable move
    let rawS = -1;
    for (const o of al.ops) if (isPlaced(o)) rawS = o.s;
    const rawChord = rawS >= 0 ? chordOfS[rawS] : pin !== undefined ? chordAtBeat(pin) : -1;
    if (rawChord >= 0) here = positionAtChord(rawChord);
    const h = holdChord(P, al, rawChord);
    const canFreeze = (!tied && !seg.pending) || P.length > MAX_OPEN_NOTES;
    let frozenUpTo: number | undefined;
    const pts = pointsOf(P, al);
    seg.msPerBeat = recentMsPerBeat(pts) ?? seg.msPerBeat;
    const placedS = al.ops.filter(isPlaced).map((o) => o.s);
    const firstS = seg.anchor === undefined && placedS.length ? Math.min(...placedS) : -Infinity;
    const lastMs = P[P.length - 1].note.onMs;
    for (let k = 0; k < order.length; k++) {
      const m = order[k];
      const after = placedAfter.get(m) ?? 0;
      if (after < 1) break;
      const b = byBar.get(m)!;
      const edgeSkip = k === 0 && seg.anchor === undefined && coverage(b) < EDGE_BAR_MIN_COVERAGE;
      const freeze = canFreeze && after >= FREEZE_LOOKAHEAD_NOTES && (frozenUpTo !== undefined || k === 0);
      if (freeze) {
        frozenUpTo = m;
        if (!edgeSkip) {
          const pass = makePass(b, pts, true, lastMs, firstS);
          finals.push(pass);
          noteSegmentBars(m, pass.startMs);
        }
      } else if (!edgeSkip && !h?.holding) {
        // (while the shown place holds, bars are not shown as left)
        provisional.push(makePass(b, pts, false, lastMs, firstS));
      }
    }
    if (frozenUpTo !== undefined) {
      // consume the frozen bars' notes; the open notes continue from the next bar
      const keep: Played[] = [];
      al.ops.forEach((o, k) => {
        if (o.p < 0) return;
        const m = bars[k];
        if (o.kind === 'match' && m !== undefined && m <= frozenUpTo!) seg.ctx.push({ beat: S[o.s].onsetBeats, ms: P[o.p].note.onMs, idx: P[o.p].idx });
        if (o.kind === 'drop' || (m !== undefined && m <= frozenUpTo!)) return;
        keep.push(P[o.p]);
      });
      seg.notes = keep;
      const last = barNotes.get(frozenUpTo);
      if (last) seg.anchor = Math.max(...last) + 1;
      // from now on the tracker is checked against the place the follower settled on
      let lastS = -1;
      for (const o of al.ops) if (isPlaced(o)) lastS = o.s;
      if (lastS >= 0) seg.trackBeat = S[lastS].onsetBeats;
      seg.shift = 0;
      // keep the timing context small
      const lastBeat = seg.ctx.length ? seg.ctx[seg.ctx.length - 1].beat : 0;
      seg.ctx = seg.ctx.filter((c) => c.beat >= lastBeat - 2 * TIMING_CONTEXT_BEATS);
    }
    if (h) position = positionAtChord(h.chord);
  };

  const positionAtChord = (c: number): FollowPosition => {
    const next = c + 1 < onsets.length ? c + 1 : undefined;
    return { measure: chordMeasure[c], beat: onsets[c], nextBeat: next === undefined ? undefined : onsets[next], expected: next === undefined ? [] : [...chordPitches[next]].sort((a, b) => a - b) };
  };

  /**
   * The tracker moved elsewhere: split the open notes between the old place (continued) and the new one.
   * On ties the old place wins (the continuation of the previous bar).
   */
  const handleJump = (newBeat: number) => {
    const P = ordered(seg.notes);
    const n = P.length;
    const oldPin = pinOf(seg);
    const scores: { k: number; total: number }[] = [];
    for (let k = 0; k <= n; k++) {
      if (k > 0 && k < n - 8 && !pauseAt(P, k)) continue;
      const canOld = seg.anchor !== undefined || oldPin !== undefined;
      const a = k === 0 ? 0 : canOld ? align(P.slice(0, k), seg.anchor, seg.anchor === undefined ? oldPin : undefined, true).score : -DROP * k;
      const b = k === n ? 0 : align(P.slice(k), undefined, newBeat).score;
      scores.push({ k, total: a + b + (pauseAt(P, k) ? PAUSE_SPLIT_BONUS : 0) });
    }
    // best split; on ties no jump at all if that is as good, else the earliest split (notes that fit
    // both places go to the new place: the tracker has already moved there)
    const top = Math.max(...scores.map((x) => x.total));
    const ties = scores.filter((x) => x.total >= top - 1e-9);
    const bestK = ties.some((x) => x.k === n) ? n : ties[0].k;
    seg.pending = undefined;
    if (bestK === n) return; // the old place explains the notes at least as well: no jump
    if (bestK === 0 && seg.anchor === undefined) {
      // the same notes fit the new place: the tracker resolved a repeat, not a jump
      seg.trackBeat = newBeat;
      seg.shift = 0;
      return;
    }
    const moved = new Set(P.slice(bestK).map((p) => p.idx));
    const rest = seg.notes.filter((p) => moved.has(p.idx));
    seg.notes = seg.notes.filter((p) => !moved.has(p.idx));
    closeSegment(oldPin);
    seg = { ...newSegment(), notes: rest, trackBeat: newBeat };
  };

  /** Silence that closes the open segment: longer when the player is slow and the next note is far away. */
  const silenceLimit = () => {
    const mpb = seg.msPerBeat;
    const gap = here?.nextBeat !== undefined ? here.nextBeat - here.beat : 1;
    if (!mpb) return SILENCE_CLOSE_MS;
    return Math.min(SILENCE_CLOSE_MAX_MS, Math.max(SILENCE_CLOSE_MS, mpb * (gap + SILENCE_EXTRA_BEATS)));
  };

  let prevPlayed: Played | undefined;
  /** Was this note played after an unexpected pause (or as part of a chord that was)? */
  const pauseBefore = (note: PlayedNote): boolean => {
    const prev = prevPlayed;
    if (!prev || !seg.notes.length) return false;
    const gap = note.onMs - prev.note.onMs;
    if (gap <= CHORD_MS) return !!prev.pause;
    const mpb = seg.msPerBeat;
    if (!mpb || !here) return false;
    const expected = Math.max(0, (here.nextBeat ?? here.beat + 1) - here.beat) * mpb;
    return gap - expected > Math.max(PAUSE_MIN_MS, PAUSE_BEATS * mpb);
  };

  const isContinuation = (from: number, to: number) => to >= from - CONTINUE_BACK_BEATS && to <= from + maxBarBeats + CONTINUE_FWD_EXTRA_BEATS;

  const onNote = (note: PlayedNote, playedIndex?: number): FollowState => {
    const idx = playedIndex ?? count;
    count++;
    if (goal && finals.length > goal.finals) goal = undefined;
    if (lastNoteMs !== undefined && note.onMs - lastNoteMs >= silenceLimit() && (seg.notes.length || seg.firstBar !== undefined)) closeSegment();
    if (lastNoteMs === undefined || note.onMs - lastNoteMs > CHORD_MS) eventNo++;
    recent.push(note);
    if (recent.length > 64) recent.splice(0, 32);
    lastNoteMs = note.onMs;
    const r = track!(note);
    const played: Played = { note, idx, pause: pauseBefore(note) };
    prevPlayed = played;
    seg.notes.push(played);
    const ambiguous = !!r.ambiguousWith?.length;
    if (r.status === 'tracking' && r.beat !== undefined) {
      const ref = seg.trackBeat;
      if (ref === undefined || isContinuation(ref, r.beat)) {
        seg.trackBeat = r.beat;
        seg.pending = undefined;
      } else if (r.jumped || (seg.pending && isContinuation(seg.pending.beat, r.beat))) {
        // confirmed: a jump (or the tracker settled on another copy of a repeated passage)
        handleJump(r.beat);
      } else {
        seg.pending = { beat: r.beat, count: 1 };
      }
    }
    refresh(ambiguous);
    return publish();
  };

  const tick = (nowMs: number): FollowState => {
    if ((seg.notes.length || seg.firstBar !== undefined) && lastNoteMs !== undefined && nowMs - lastNoteMs >= silenceLimit()) {
      closeSegment();
      return publish();
    }
    return state;
  };

  const goTo = (measure: number): FollowState => {
    const target = positionAtBar(song, hands, measure);
    if (!target) return state;
    if (seg.notes.length || seg.firstBar !== undefined) closeSegment();
    resetTrack();
    shown = undefined;
    here = undefined;
    prevPlayed = undefined;
    recent.length = 0;
    goal = { measure: target.measure, chord: chordAtBeat(target.beat), event: eventNo, finals: finals.length };
    position = target;
    return publish();
  };

  const finish = (): FollowState => {
    if (seg.notes.length || seg.firstBar !== undefined) closeSegment();
    position = undefined;
    here = undefined;
    return publish();
  };

  const records = () => recordsOf(finals);

  const jumps = (): SessionJump[] => {
    const out: SessionJump[] = [];
    for (let k = 1; k < segments.length; k++) {
      const a = segments[k - 1], b = segments[k];
      if (b.firstBar !== a.lastBar + 1) out.push({ atMs: b.startMs, fromMeasure: a.lastBar, toMeasure: b.firstBar });
    }
    return out;
  };

  const tempoBpm = (): number | undefined => {
    // consecutive matched notes within each final pass sequence, in score order
    const ratios: number[] = [];
    const byId = new Map(S.map((n) => [n.id, n]));
    let prev: { beat: number; ms: number } | undefined;
    for (const p of finals) {
      for (const x of p.notes) {
        if (x.result !== 'correct' && x.result !== 'early' && x.result !== 'late') continue;
        const sn = byId.get(x.scoreNoteId);
        const pn = x.playedIndex;
        if (!sn || pn === undefined) continue;
        const ms = noteTimes.get(pn);
        if (ms === undefined) continue;
        if (prev) {
          const db = sn.onsetBeats - prev.beat;
          if (db > 0.01 && db <= maxBarBeats) {
            const r = (ms - prev.ms) / db;
            if (r >= MIN_MS_PER_BEAT && r <= MAX_MS_PER_BEAT) ratios.push(r);
          }
        }
        prev = { beat: sn.onsetBeats, ms };
      }
    }
    return ratios.length ? 60000 / median(ratios) : undefined;
  };

  const noteTimes = new Map<number, number>();
  const onNoteTimed = (n: PlayedNote, playedIndex?: number) => {
    noteTimes.set(playedIndex ?? count, n.onMs);
    return onNote(n, playedIndex);
  };

  return {
    onNote: onNoteTimed,
    tick,
    goTo,
    finish,
    get state() { return state; },
    records,
    jumps,
    tempoBpm,
    get lastNoteMs() { return lastNoteMs; },
  };
}

/** Median ms per beat between consecutive matched notes (in time order) over the last few notes. */
function recentMsPerBeat(pts: { beat: number; ms: number }[]): number | undefined {
  const q = [...pts].sort((a, b) => a.ms - b.ms).slice(-10);
  const r: number[] = [];
  for (let i = 1; i < q.length; i++) {
    const db = q[i].beat - q[i - 1].beat;
    if (db > 0.01) {
      const x = (q[i].ms - q[i - 1].ms) / db;
      if (x >= MIN_MS_PER_BEAT && x <= MAX_MS_PER_BEAT) r.push(x);
    }
  }
  return r.length ? median(r) : undefined;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

/** Match records of bar passes, for Session.matches. */
export function recordsOf(passes: BarPass[]): MatchRecord[] {
  const out: MatchRecord[] = [];
  for (const p of passes) {
    for (const x of p.notes) {
      const r: MatchRecord = { scoreNoteId: x.scoreNoteId, result: x.result };
      if (x.playedIndex !== undefined) r.playedIndex = x.playedIndex;
      if (x.timingMs !== undefined) r.timingMs = x.timingMs;
      out.push(r);
    }
    for (const e of p.extras) out.push({ playedIndex: e, result: 'extra' });
  }
  return out;
}

/** This many bars in a row without one right note of a hand: the player practises the other hand alone. */
export const HAND_ABSENT_BARS = 2;

/**
 * "Both hands" without telling the app when only one hand plays: where one hand is entirely absent for
 * HAND_ABSENT_BARS bars in a row while the other one is played, its notes are not expected (instead of
 * missed). A few dropped notes, or one bar without a hand, still count as misses.
 */
export function withoutAbsentHand(passes: BarPass[], handOf: (scoreNoteId: string) => 'L' | 'R' | undefined): { passes: BarPass[]; hands: HandsSetting } {
  const isHit = (n: FollowNoteResult) => n.result === 'correct' || n.result === 'early' || n.result === 'late';
  const out = [...passes];
  const alone = new Set<number>(); // passes scored for one hand
  const played = new Set<'L' | 'R'>();
  for (const hand of ['L', 'R'] as const) {
    let run: number[] = [];
    const flush = () => {
      if (run.length >= HAND_ABSENT_BARS) {
        for (const i of run) {
          const p = out[i];
          const notes = p.notes.filter((n) => handOf(n.scoreNoteId) !== hand);
          const stray = p.notes.filter((n) => handOf(n.scoreNoteId) === hand && n.playedIndex !== undefined).map((n) => n.playedIndex!);
          out[i] = { ...p, notes, extras: [...p.extras, ...stray], expected: notes.length };
          alone.add(i);
        }
      }
      run = [];
    };
    passes.forEach((p, i) => {
      const mine = p.notes.filter((n) => handOf(n.scoreNoteId) === hand);
      const other = p.notes.filter((n) => handOf(n.scoreNoteId) !== hand);
      if (!mine.length) return; // nothing to play for this hand: says nothing
      if (!mine.some(isHit) && other.filter(isHit).length * 2 >= other.length && other.length) run.push(i);
      else flush();
    });
    flush();
  }
  out.forEach((p) => p.notes.forEach((n) => { const h = handOf(n.scoreNoteId); if (h) played.add(h); }));
  return { passes: out, hands: alone.size && played.size === 1 ? [...played][0] : 'both' };
}

/** Hits / expected over passes, and the matcher-style accuracy (hits / (hits + wrong + missed + extra)). */
export function followTotals(passes: BarPass[]) {
  let hits = 0, expected = 0, wrong = 0, missed = 0, extra = 0, early = 0, late = 0;
  for (const p of passes) {
    hits += p.hits;
    expected += p.expected;
    extra += p.extras.length;
    for (const n of p.notes) {
      if (n.result === 'wrong') wrong++;
      else if (n.result === 'missed') missed++;
      else if (n.result === 'early') early++;
      else if (n.result === 'late') late++;
    }
  }
  const judged = hits + wrong + missed + extra;
  return { hits, expected, wrong, missed, extra, early, late, accuracy: judged ? hits / judged : undefined };
}
