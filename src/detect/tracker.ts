// Incremental song/position tracker (phase 4).
// On every played note: regroup chords, gather candidate positions (index lookup for all songs,
// full-song alignment for the song(s) being tracked, and the surviving beam), score each by
// decayed local alignment plus a rhythm term, and pick the best with a continuity prior: moving
// forward is free, any other move costs `jumpPenalty`. One wrong note therefore never moves the
// tracker, while a real jump overtakes the old position after a few notes.
import type { HandsSetting, PlayedNote, SessionJump } from '../core/types';
import { alignWindow, DEFAULT_ALIGN, rhythmScore, traceback, type AlignParams } from './align';
import { addToEvent, DEFAULT_CHORD_MS, lookupCandidates, newPlayedEvent, type DetectIndex, type PlayedEvent } from './index';

export type DetectCandidate = {
  songId: string;
  hands: HandsSetting;
  measure: number;
  eventIndex: number; // index into the variant's chord events
  beat: number; // onset of that event, in beats
  score: number; // decayed alignment score + rhythm term - continuity penalty
};

export type TrackerResult = {
  status: 'listening' | 'tracking';
  songId?: string;
  hands?: HandsSetting;
  measure?: number;
  eventIndex?: number;
  beat?: number;
  confidence: number; // 0..1
  candidates: DetectCandidate[]; // top 3 distinct (song, bar) locations
  ambiguousWith?: DetectCandidate[]; // other places that match equally well (repeats, shared openings)
  jumped?: SessionJump;
};

export type TrackerOptions = {
  songId?: string; // restrict to one known song (position-only tracking)
  hands?: HandsSetting; // restrict to one hand variant
  chordMs?: number; // played notes within this many ms of a chord's first note form one chord
  windowEvents?: number; // played events aligned per candidate
  align?: Partial<AlignParams>;
  jumpPenalty?: number; // moving within the song other than forward
  songSwitchPenalty?: number; // moving to another song
  handsSwitchPenalty?: number;
  rhythmWeight?: number;
  recentEvents?: number; // how many recent played events are checked for misses
  missPenalty?: number; // per recent played event that does not match at a position
  segmentEvents?: number; // when 2 of this many recent events miss at the tracked place, re-anchor...
  segmentNotes?: number; // ...on the notes played since its last match, once there are this many
  segmentMargin?: number; // ...and the best place there beats any other place by this much
  holdPenalty?: number; // extra cost of moving away while the tracked place still matches
  stableEvents?: number; // events followed before a move counts as a jump / switching songs gets expensive
  tieEps?: number; // scores closer than this are "equal"
  aliveMargin?: number; // hypotheses within this of the best are kept as equally current
  reportScore?: number; // minimum alignment score to report a song
  lostScore?: number;
  lostNotes?: number; // notes below lostScore before the tracker lets go
  maxIndexCandidates?: number;
  beam?: number;
};

export type Tracker = {
  onNote(n: PlayedNote): TrackerResult;
  /** Restrict to a song (and optionally hands), or pass undefined to search all songs again. */
  setSong(songId?: string, hands?: HandsSetting): void;
  reset(): void;
  readonly result: TrackerResult;
};

type Hyp = {
  v: number; pos: number; songIdx: number; beat: number; measure: number;
  S: number; rhythm?: number; misses: number; hit: Uint8Array; A: number; pen: number;
  move: Move; // relation to the place(s) tracked so far
};
type Move = 'start' | 'forward' | 'hands' | 'jump' | 'song';
type Anchor = { v: number; pos: number; songIdx: number; beat: number; measure: number; count: number };

const EMPTY: TrackerResult = { status: 'listening', confidence: 0, candidates: [] };

export function createTracker(index: DetectIndex, opts: TrackerOptions = {}): Tracker {
  const o = {
    chordMs: DEFAULT_CHORD_MS, windowEvents: 16, jumpPenalty: 0.5, songSwitchPenalty: 2, handsSwitchPenalty: 0.3, rhythmWeight: 0.8,
    tieEps: 0.1, aliveMargin: 0.3, reportScore: 0.8, lostScore: 0.6, lostNotes: 5,
    maxIndexCandidates: 24, beam: 8, recentEvents: 3, missPenalty: 0.7, segmentEvents: 3, segmentNotes: 4, segmentMargin: 0.3, stableEvents: 6, holdPenalty: 0.8, ...opts,
  };
  const prm: AlignParams = { ...DEFAULT_ALIGN, ...opts.align };
  const M = o.windowEvents;
  let sMax = 0;
  for (let k = 0; k < M; k++) sMax += Math.pow(prm.decay, k);
  const back = Math.ceil(M * 1.4) + 2;

  let restrictSong: number | undefined;
  let restrictVariants: Set<number> | undefined;
  let events: PlayedEvent[] = [];
  let eventCount = 0;
  let alive: Anchor[] = [];
  let beam: Anchor[] = [];
  let chosen: Anchor | undefined;
  let prevTied: Anchor[] = []; // places reported as equally good as `chosen`
  let lostCount = 0;
  let stableSince = 0; // event count when the tracked place last moved discontinuously
  let songSince = 0; // event count when the tracked song last changed
  let result: TrackerResult = EMPTY;

  const setSong = (songId?: string, hands?: HandsSetting) => {
    restrictSong = songId === undefined ? undefined : index.songIdx.get(songId);
    if (songId !== undefined && restrictSong === undefined) throw new Error(`Unknown song: ${songId}`);
    restrictVariants = undefined;
    if (restrictSong !== undefined || hands) {
      restrictVariants = new Set(
        index.variants.filter((v) => (restrictSong === undefined || v.songIdx === restrictSong) && (!hands || v.hands === hands || index.variantsBySong[v.songIdx].length === 1)).map((v) => v.id),
      );
    }
    alive = alive.filter((a) => !restrictVariants || restrictVariants.has(a.v));
    beam = beam.filter((a) => !restrictVariants || restrictVariants.has(a.v));
    if (chosen && restrictVariants && !restrictVariants.has(chosen.v)) chosen = undefined;
  };
  const reset = () => {
    events = []; eventCount = 0; stableSince = 0; songSince = 0; alive = []; beam = []; chosen = undefined; prevTied = []; lostCount = 0; result = EMPTY;
  };
  setSong(opts.songId, opts.hands);

  /** Is h a plausible forward continuation of anchor a? 'same' | 'hands' (same place, other hands) | false */
  const continuity = (h: Hyp, a: Anchor): false | 'same' | 'hands' => {
    if (h.songIdx !== a.songIdx) return false;
    const va = index.variants[a.v];
    const d = eventCount - a.count;
    const lo = va.beat[Math.max(0, a.pos - 3)] - 0.01; // small corrections backwards are not jumps
    const hi = va.beat[Math.min(va.n - 1, a.pos + 2 + 2 * d)] + 0.01;
    if (h.beat < lo || h.beat > hi) return false;
    return h.v === a.v ? 'same' : 'hands';
  };
  const moveOf = (h: Hyp): Move => {
    if (!alive.length) return 'start';
    let m: Move = alive.some((a) => a.songIdx === h.songIdx) ? 'jump' : 'song';
    for (const a of alive) {
      const x = continuity(h, a);
      if (x === 'same') return 'forward';
      if (x) m = 'hands';
    }
    return m;
  };
  const sameLocation = (x: Hyp, y: Hyp) => x.songIdx === y.songIdx && Math.abs(x.beat - y.beat) < 0.75;
  const toCandidate = (h: Hyp): DetectCandidate => {
    const v = index.variants[h.v];
    return { songId: v.songId, hands: v.hands, measure: h.measure, eventIndex: h.pos, beat: h.beat, score: Math.round(h.A * 100) / 100 };
  };

  /** Align P in every window; return the local maxima (top 4 per window) as hypotheses. */
  const alignAll = (P: PlayedEvent[], wins: Map<number, [number, number][]>): Hyp[] => {
    const hyps: Hyp[] = [];
    for (const [vid, list] of wins) {
      const v = index.variants[vid];
      list.sort((x, y) => x[0] - y[0]);
      const merged: [number, number][] = [];
      for (const w of list) {
        const m = merged[merged.length - 1];
        if (m && w[0] <= m[1]) m[1] = Math.max(m[1], w[1]); else merged.push([w[0], w[1]]);
      }
      for (const [a, b] of merged) {
        const { scores } = alignWindow(v, a, b, P, prm);
        const peaks: number[] = [];
        for (let j = 0; j < scores.length; j++) {
          const s = scores[j];
          if (s < 0.5) continue;
          if (j > 0 && scores[j - 1] >= s) continue;
          if (j + 1 < scores.length && scores[j + 1] > s) continue;
          peaks.push(j);
        }
        peaks.sort((x, y) => scores[y] - scores[x]);
        for (const j of peaks.slice(0, 4)) {
          const pos = a + j;
          const tr = traceback(v, a, b, P, pos);
          const rhythm = o.rhythmWeight ? rhythmScore(tr.pairs, P, v) : undefined;
          let misses = 0;
          for (let i = Math.max(0, P.length - o.recentEvents); i < P.length; i++) if (!tr.hit[i]) misses++;
          hyps.push({ v: vid, pos, songIdx: v.songIdx, beat: v.beat[pos], measure: v.measure[pos], S: scores[j], rhythm, misses, hit: tr.hit, A: 0, pen: 0, move: 'start' });
        }
      }
    }
    return hyps;
  };

  /**
   * After the tracked place stops matching, compare places on the notes played since then only, so
   * that a jump is followed as soon as the new notes single out one place.
   */
  const reanchor = (P: PlayedEvent[], wins: Map<number, [number, number][]>, dedup: Hyp[]): Hyp | undefined => {
    const M = P.length;
    const cur = dedup.find((h) => h.move === 'forward' || h.move === 'hands');
    const k = Math.min(M, o.segmentEvents);
    let curMiss = k;
    if (cur) { curMiss = 0; for (let i = M - k; i < M; i++) if (!cur.hit[i]) curMiss++; }
    // a single miss is a wrong note, not a jump
    if (curMiss < 2) return undefined;
    // the segment starts after the tracked place's last match
    let from = M - k;
    if (cur) { from = Math.max(0, M - k - 1); while (from < M && cur.hit[from]) from++; }
    const seg = P.slice(from);
    let notes = 0;
    for (const e of seg) notes += e.cnt;
    if (seg.length < 2 || notes < o.segmentNotes) return undefined;
    // only places in the song(s) being tracked: switching songs goes through the normal path
    const hs = alignAll(seg, wins).filter((h) => h.hit.every((x) => x === 1) && alive.some((a) => a.songIdx === h.songIdx));
    for (const h of hs) h.A = h.S + (h.rhythm === undefined ? 0 : o.rhythmWeight * (h.rhythm - 0.6));
    hs.sort((x, y) => y.A - x.A || x.songIdx - y.songIdx || x.beat - y.beat || x.v - y.v);
    const top = hs[0];
    if (!top) return undefined;
    let pick = top;
    for (const h of hs) {
      if (h === top || sameLocation(h, top) || h.A < top.A - o.segmentMargin) continue;
      // an equally good place: fine if it is an earlier copy in the same song (repeat), else wait
      if (h.songIdx !== top.songIdx) return undefined;
      if (h.A >= top.A - o.tieEps && h.beat < pick.beat) pick = h;
      else if (h.A < top.A - o.tieEps) return undefined;
    }
    return pick;
  };

  const onNote = (note: PlayedNote): TrackerResult => {
    const last = events[events.length - 1];
    if (last && Math.abs(note.onMs - last.onMs) <= o.chordMs) addToEvent(last, note.pitch);
    else {
      events.push(newPlayedEvent(note));
      eventCount++;
      if (events.length > 4 * M) events = events.slice(-2 * M);
    }
    const P = events.slice(-M);

    // 1. candidate windows per variant
    const wins = new Map<number, [number, number][]>();
    const addWin = (v: number, a: number, b: number) => {
      if (restrictVariants && !restrictVariants.has(v)) return;
      const n = index.variants[v].n;
      a = Math.max(0, a); b = Math.min(n, b);
      if (b <= a) return;
      const l = wins.get(v);
      if (l) l.push([a, b]); else wins.set(v, [[a, b]]);
    };
    const focus = new Set<number>();
    if (restrictSong !== undefined) focus.add(restrictSong);
    for (const a of alive) focus.add(a.songIdx);
    for (const si of focus) for (const v of index.variantsBySong[si]) addWin(v, 0, index.variants[v].n);
    if (restrictSong === undefined) {
      for (const h of lookupCandidates(index, events, { maxCandidates: o.maxIndexCandidates, variants: restrictVariants })) addWin(h.variant, h.pos - back, h.pos + 4);
    }
    for (const b of beam) addWin(b.v, b.pos - back, b.pos + 4 + 2 * (eventCount - b.count));

    // 2. align and collect local maxima
    const hyps = alignAll(P, wins);
    // 3. continuity prior (switching songs is cheap until the tracker has followed one for a while)
    const stable = songSince <= eventCount - o.stableEvents;
    for (const h of hyps) h.move = moveOf(h);
    // while the tracked place still matches (at most one recent miss), moving away costs extra
    let holding = false;
    if (stableSince <= eventCount - o.stableEvents) {
      for (const h of hyps) if ((h.move === 'forward' || h.move === 'hands') && h.misses <= 1) holding = true;
    }
    for (const h of hyps) {
      const rb = h.rhythm === undefined ? 0 : o.rhythmWeight * (h.rhythm - 0.6);
      h.pen = { start: 0, forward: 0, hands: o.handsSwitchPenalty, jump: o.jumpPenalty, song: stable ? o.songSwitchPenalty : o.jumpPenalty }[h.move];
      if (holding && (h.move === 'jump' || h.move === 'song')) h.pen += o.holdPenalty;
      h.A = h.S + rb - h.pen - o.missPenalty * h.misses;
    }
    // stable order: score, then song order, then earlier position, then hands (both, R, L)
    hyps.sort((x, y) => y.A - x.A || x.songIdx - y.songIdx || x.beat - y.beat || x.v - y.v);
    const dedup: Hyp[] = [];
    for (const h of hyps) if (!dedup.some((d) => d.v === h.v && Math.abs(d.pos - h.pos) <= 1)) dedup.push(h);

    const best = dedup[0];
    const prev = chosen;
    let jumped: SessionJump | undefined;
    // the player stopped matching anything known around here (e.g. switched songs): search afresh
    if (!best || best.S < o.lostScore) lostCount++; else lostCount = 0;
    if (lostCount >= o.lostNotes) { alive = []; chosen = undefined; prevTied = []; }

    let pick: Hyp | undefined;
    let tied: Hyp[] = [];
    const re = alive.length ? reanchor(P, wins, dedup) : undefined;
    if (re) {
      pick = dedup.find((h) => h.v === re.v && Math.abs(h.pos - re.pos) <= 1) ?? { ...re, move: moveOf(re) };
    } else if (best && best.S >= o.reportScore) {
      // equal matches elsewhere: report the earliest place in the same song
      const ties = dedup.filter((h) => h !== best && h.A >= best.A - o.tieEps && !sameLocation(h, best));
      pick = best;
      for (const t of ties) if (t.songIdx === pick.songIdx && t.beat < pick.beat && t.S >= best.S - o.tieEps) pick = t;
      tied = [best, ...ties].filter((h) => h !== pick && !sameLocation(h, pick!));
    }
    if (pick) {
      // moved away from the reported place (and from any place reported as equally good)?
      const moved = !prev || ![prev, ...prevTied].some((a) => continuity(pick!, a));
      // a jump is only reported once the old place was followed for a while (not while still locking on)
      if (prev && moved && pick.songIdx === prev.songIdx && pick.measure !== prev.measure && stableSince <= eventCount - o.stableEvents) {
        jumped = { atMs: note.onMs, fromMeasure: prev.measure, toMeasure: pick.measure };
      }
      if (moved) stableSince = eventCount;
      if (!prev || pick.songIdx !== prev.songIdx) songSince = eventCount;
      const anchor = (h: Hyp): Anchor => ({ v: h.v, pos: h.pos, songIdx: h.songIdx, beat: h.beat, measure: h.measure, count: eventCount });
      chosen = anchor(pick);
      // exact copies (repeats, shared openings): resolving between them later is not a jump
      prevTied = tied.filter((h) => Math.abs(h.A - pick!.A) < 0.02).map(anchor);
      const al: Hyp[] = [pick];
      for (const h of dedup) {
        if (al.length >= 4) break;
        if (h.A >= pick.A - o.aliveMargin && h.S >= o.reportScore && !al.some((x) => sameLocation(x, h))) al.push(h);
      }
      alive = al.map(anchor);
      beam = dedup.slice(0, o.beam).map(anchor);
    } else {
      beam = dedup.slice(0, o.beam).map((h) => ({ v: h.v, pos: h.pos, songIdx: h.songIdx, beat: h.beat, measure: h.measure, count: eventCount }));
    }

    // 4. report
    const candidates: DetectCandidate[] = [];
    const seen = new Set<string>();
    for (const h of dedup) {
      const c = toCandidate(h);
      const k = `${c.songId}|${c.measure}`;
      if (seen.has(k)) continue;
      seen.add(k);
      candidates.push(c);
      if (candidates.length >= 3) break;
    }
    if (!pick || !chosen) {
      result = { status: 'listening', confidence: 0, candidates };
      return result;
    }
    const q = Math.min(1, pick.S / sMax);
    const rival = dedup.find((h) => h.songIdx !== pick!.songIdx);
    const margin = rival ? Math.max(0, Math.min(1, (pick.A - rival.A) / 1.5)) : 1;
    let confidence = q * (0.5 + 0.5 * margin);
    if (tied.some((t) => t.songIdx === pick!.songIdx)) confidence *= 0.85;
    const v = index.variants[pick.v];
    result = {
      status: 'tracking',
      songId: v.songId, hands: v.hands, measure: pick.measure, eventIndex: pick.pos, beat: pick.beat,
      confidence: Math.round(confidence * 1000) / 1000,
      candidates,
      ambiguousWith: tied.length ? tied.map(toCandidate) : undefined,
      jumped,
    };
    return result;
  };

  return { onNote, setSong, reset, get result() { return result; } };
}
