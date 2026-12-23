// Pure, deterministic note matcher. No DOM, no timers: safe to run in a Web Worker.
//
// Wait mode: the cursor stops at each chord until all its pitches are played (any order).
// Play-along mode: each expected note has a due time; played notes are matched by pitch and time.
import { beatsToMs, groupChords, measureAtBeat, msToBeats, playableNotes } from '../core/music';
import type { MatchRecord, MatchResultKind, PlayedNote, ScoreNote, SessionSettings, Song } from '../core/types';

export type MatcherOptions = {
  /** settings.timingWindowScale: 1 = default windows, >1 looser. */
  timingWindowScale?: number;
  /** Extra delay before a note is declared missed (e.g. latencyMs + a frame), so late-arriving input can still match. */
  missGraceMs?: number;
  /** First bar to play when not looping (default 1). */
  startMeasure?: number;
  /** Base windows at 100% tempo, before scaling. */
  correctWindowMs?: number; // default 80
  acceptWindowMs?: number; // default 250
};

export type MatchCounts = Record<MatchResultKind, number>;

export type PassSummary = {
  pass: number; // 0-based
  startMs: number;
  counts: MatchCounts;
  accuracy: number; // 0..1
  complete: boolean; // every expected note of the pass resolved
};

export type MatcherState = {
  mode: SessionSettings['mode'];
  started: boolean;
  finished: boolean;
  pass: number;
  /** The latest pass in which every note was judged (-1: none yet). */
  lastComplete: number;
  /** Wait mode: chord index in the practised range. Play-along: index of the earliest unresolved expected note. */
  cursor: number;
  measure: number;
  /** Score position in quarter beats from song start (for the notation cursor / piano roll). */
  beat: number;
  /** Wait mode: the chord the cursor waits on. Play-along: the next unresolved chord. */
  expected: ScoreNote[];
  /** Wait mode: pitches of `expected` not played yet. Play-along: same as expected pitches. */
  pendingPitches: number[];
  /** Practising one hand: score notes of the other hand played along in the current pass. Shown, not judged. */
  otherPlayed: string[];
  lastTimeMs: number;
};

export type MatcherResults = {
  records: MatchRecord[];
  played: PlayedNote[];
  passes: PassSummary[];
  counts: MatchCounts;
  accuracy: number;
  /**
   * Practising one hand: notes of the other hand that were played along with it, of those there were in the finished passes.
   * They are not judged.
   */
  otherHand: { played: number; expected: number };
  /** Latest judgement per score note id (current pass wins). */
  noteStatus: Record<string, MatchResultKind>;
};

export type MatcherWindows = { correctMs: number; acceptMs: number };

export type Matcher = {
  readonly song: Song;
  readonly settings: SessionSettings;
  readonly windows: MatcherWindows;
  /** Play-along: time (performance.now() timebase) of the downbeat of the first practised bar. Wait: session start. */
  start(atMs: number): void;
  onNote(note: PlayedNote): MatchRecord[];
  /** Emits misses whose window has closed. Call every frame in play-along. */
  tick(nowMs: number): MatchRecord[];
  /** Score position (quarter beats) at a time; in wait mode the current chord's onset. */
  positionAt(nowMs: number): number;
  readonly state: MatcherState;
  readonly results: MatcherResults;
};

export const emptyCounts = (): MatchCounts => ({ correct: 0, early: 0, late: 0, wrong: 0, missed: 0, extra: 0 });

/** Share of judged events that were hits (correct, early or late). Wrong notes are not double-counted as misses. */
export function accuracyOf(c: MatchCounts): number {
  const hits = c.correct + c.early + c.late;
  const total = hits + c.wrong + c.missed + c.extra;
  return total ? hits / total : 1;
}

export function countRecords(records: MatchRecord[]): MatchCounts {
  const c = emptyCounts();
  for (const r of records) c[r.result]++;
  return c;
}

/** Timing windows: wider at slower tempo (capped at 2x) and scaled by the user's preference. */
export function computeWindows(tempoPct: number, opts: MatcherOptions = {}): MatcherWindows {
  const tempoFactor = Math.min(2, Math.max(1, 100 / Math.max(1, tempoPct)));
  const scale = Math.min(3, Math.max(0.5, tempoFactor * (opts.timingWindowScale ?? 1)));
  const correctMs = (opts.correctWindowMs ?? 80) * scale;
  const acceptMs = Math.max(correctMs + 20, Math.min(600, (opts.acceptWindowMs ?? 250) * scale));
  return { correctMs, acceptMs };
}

/** Wait mode: a gap this long may mean that the player goes back to the start of the loop. */
export const RESTART_PAUSE_MS = 1200;

type Expected = {
  note: ScoreNote;
  due: number;
  pass: number;
  status: 'pending' | 'matched' | 'missed';
  wrongTried: boolean;
};

export function createMatcher(song: Song, settings: SessionSettings, opts: MatcherOptions = {}): Matcher {
  const mode = settings.mode;
  const bpm = (song.tempoBpm * settings.tempoPct) / 100;
  const windows = computeWindows(settings.tempoPct, opts);
  const grace = Math.max(0, opts.missGraceMs ?? 0);
  const lastMeasure = song.measures.length ? song.measures[song.measures.length - 1].index : 1;
  const loop = settings.loop ? ([Math.min(...settings.loop), Math.max(...settings.loop)] as [number, number]) : undefined;
  const [fromBar, toBar] = loop ?? [opts.startMeasure ?? 1, lastMeasure];
  const mFrom = song.measures.find((m) => m.index === fromBar);
  const mTo = song.measures.find((m) => m.index === toBar);
  const rangeStartBeat = mFrom?.startBeats ?? 0;
  const rangeEndBeat = mTo ? mTo.startBeats + mTo.lengthBeats : Math.max(rangeStartBeat, ...song.notes.map((n) => n.onsetBeats + n.durationBeats));
  const rangeNotes = playableNotes(song, settings.hands).filter((n) => n.measure >= fromBar && n.measure <= toBar);
  const chords = groupChords(rangeNotes);
  // One hand is practised, but the player may add the other one: its notes, in their place, are not mistakes.
  const lastOnset0 = rangeNotes[rangeNotes.length - 1]?.onsetBeats ?? -Infinity;
  const otherNotes = settings.hands === 'both' ? [] : playableNotes(song, settings.hands === 'L' ? 'R' : 'L').filter((n) => n.measure >= fromBar && n.measure <= toBar);
  const otherPlayed = new Set<string>();
  const passLenMs = Math.max(1, beatsToMs(rangeEndBeat - rangeStartBeat, bpm));

  const records: MatchRecord[] = [];
  const played: PlayedNote[] = [];
  const passes: PassSummary[] = [];
  const passRecords: MatchRecord[][] = [];
  const noteStatus: Record<string, MatchResultKind> = {};
  let started = false;
  let t0 = 0;
  let lastTime = -Infinity;

  // ---- shared bookkeeping
  const ensurePassEntry = (p: number, startMs: number) => {
    while (passes.length <= p) {
      passes.push({ pass: passes.length, startMs, counts: emptyCounts(), accuracy: 1, complete: false });
      passRecords.push([]);
    }
  };
  const emit = (rec: MatchRecord, pass: number, out: MatchRecord[]) => {
    const p = Math.max(0, pass);
    ensurePassEntry(p, mode === 'playalong' ? t0 + p * passLenMs : lastTime);
    rec.pass = p;
    records.push(rec);
    out.push(rec);
    passRecords[p].push(rec);
    const s = passes[p];
    s.counts[rec.result]++;
    s.accuracy = accuracyOf(s.counts);
    // Wrong is only attributed to unresolved notes, so a later hit simply overwrites it.
    if (rec.scoreNoteId) noteStatus[rec.scoreNoteId] = rec.result;
  };

  // ---- play-along state
  const expected: Expected[] = [];
  let generatedPasses = 0;
  let firstOpen = 0;
  const generatePass = () => {
    const p = generatedPasses++;
    const passStart = t0 + p * passLenMs;
    for (const n of rangeNotes) {
      expected.push({ note: n, due: passStart + beatsToMs(n.onsetBeats - rangeStartBeat, bpm), pass: p, status: 'pending', wrongTried: false });
    }
  };
  const ensurePasses = (t: number) => {
    if (!loop) {
      if (generatedPasses === 0) generatePass();
      return;
    }
    if (!Number.isFinite(t)) return;
    // Generate the next pass a little before it begins so early notes can match.
    while (t0 + generatedPasses * passLenMs - windows.acceptMs - 1000 <= t) {
      generatePass();
      if (rangeNotes.length === 0) break;
    }
  };
  const advanceFirstOpen = () => {
    while (firstOpen < expected.length && expected[firstOpen].status !== 'pending') firstOpen++;
  };
  // Expected notes are globally sorted by due time, so pass p is complete once the first open note is in a later pass.
  const markCompletePasses = () => {
    const openPass = firstOpen < expected.length ? expected[firstOpen].pass : Infinity;
    for (const s of passes) if (!s.complete && s.pass < openPass && s.pass < generatedPasses) s.complete = true;
  };
  const passAt = (t: number) => (loop ? Math.max(0, Math.floor((t - t0) / passLenMs)) : 0);

  /** Play-along: a note of the other hand that is due about now. */
  const otherHandNow = (pitch: number, t: number): boolean => {
    for (const n of otherNotes) {
      if (n.pitch !== pitch) continue;
      const due = t0 + beatsToMs(n.onsetBeats - rangeStartBeat, bpm);
      const p = loop ? Math.max(0, Math.round((t - due) / passLenMs)) : 0;
      if (Math.abs(t - due - p * passLenMs) > windows.acceptMs) continue;
      otherPlayed.add(`${p}:${n.id}`);
      return true;
    }
    return false;
  };

  // ---- wait state
  let chordIdx = 0;
  let pending = new Map<number, ScoreNote[]>(); // pitch -> notes still needed
  let waitPass = 0;
  let waitFinished = false;
  // Going back to the start of the loop: after a pause, the player plays the first two chords again.
  // `restart` collects the notes since that pause while they fit; `offTrack`: one of them did not fit the cursor.
  let restart: { chord: number; left: Set<number>; notes: { p: PlayedNote; playedIndex: number; chord: number }[]; offTrack: boolean } | undefined;
  let lastOnset = -Infinity;
  const chordPitches = (i: number) => new Set((chords[i] ?? []).map((n) => n.pitch));
  /** Follows the notes since the last pause; true once they are the opening two chords, played instead of the current ones. */
  const wantsRestart = (p: PlayedNote, playedIndex: number): boolean => {
    const paused = p.onMs - lastOnset >= RESTART_PAUSE_MS;
    lastOnset = p.onMs;
    if (!loop || chords.length < 3) return false;
    if (paused) restart = chordIdx > 0 ? { chord: 0, left: chordPitches(0), notes: [], offTrack: false } : undefined;
    if (!restart) return false;
    if (!restart.left.delete(p.pitch)) {
      restart = undefined;
      return false;
    }
    restart.notes.push({ p, playedIndex, chord: restart.chord });
    if (!pending.has(p.pitch)) restart.offTrack = true;
    if (restart.left.size) return false;
    if (restart.chord === 0) {
      restart.chord = 1;
      restart.left = chordPitches(1);
      return false;
    }
    return restart.offTrack;
  };
  /** Wait mode: a note of the other hand between the chord played last and the one waited for. */
  const otherHandHere = (pitch: number): boolean => {
    const to = chords[chordIdx]?.[0].onsetBeats ?? rangeEndBeat;
    const from = chordIdx > 0 ? chords[chordIdx - 1][0].onsetBeats : -Infinity;
    const EPS = 0.05;
    const here = otherNotes.find((n) => n.pitch === pitch && n.onsetBeats >= from - EPS && n.onsetBeats <= to + EPS);
    if (here) otherPlayed.add(`${waitPass}:${here.id}`);
    // the end of the repeat before this one
    return !!here || (chordIdx === 0 && waitPass > 0 && otherNotes.some((n) => n.pitch === pitch && n.onsetBeats >= lastOnset0 - EPS));
  };
  const loadChord = () => {
    pending = new Map();
    for (const n of chords[chordIdx] ?? []) {
      const list = pending.get(n.pitch) ?? [];
      list.push(n);
      pending.set(n.pitch, list);
    }
  };

  const start = (atMs: number) => {
    started = true;
    t0 = atMs;
    lastTime = atMs;
    if (mode === 'playalong') {
      expected.length = 0;
      generatedPasses = 0;
      firstOpen = 0;
      ensurePasses(atMs);
    } else {
      chordIdx = 0;
      waitPass = 0;
      waitFinished = chords.length === 0;
      loadChord();
    }
    ensurePassEntry(0, atMs);
  };

  const tick = (now: number): MatchRecord[] => {
    const out: MatchRecord[] = [];
    if (!started || mode !== 'playalong') return out;
    lastTime = Math.max(lastTime, now);
    ensurePasses(now);
    const limit = now - windows.acceptMs - grace;
    for (let i = firstOpen; i < expected.length; i++) {
      const e = expected[i];
      if (e.due >= limit) break;
      if (e.status !== 'pending') continue;
      e.status = 'missed';
      // A note already attempted with a wrong pitch was reported as 'wrong': don't also count it missed.
      if (!e.wrongTried) emit({ scoreNoteId: e.note.id, result: 'missed' }, e.pass, out);
    }
    advanceFirstOpen();
    markCompletePasses();
    return out;
  };

  const onNotePlayAlong = (p: PlayedNote, playedIndex: number, out: MatchRecord[]) => {
    if (!started) {
      emit({ playedIndex, result: 'extra' }, 0, out);
      return;
    }
    out.push(...tick(p.onMs));
    ensurePasses(p.onMs);
    const t = p.onMs;
    let best = -1;
    let bestAny = -1;
    let bestAnyFresh = -1;
    for (let i = firstOpen; i < expected.length; i++) {
      const e = expected[i];
      if (e.due > t + windows.acceptMs) break;
      if (e.status !== 'pending' || Math.abs(t - e.due) > windows.acceptMs) continue;
      const d = Math.abs(t - e.due);
      if (e.note.pitch === p.pitch) {
        if (best < 0 || d < Math.abs(t - expected[best].due)) best = i;
      } else {
        if (bestAny < 0 || d < Math.abs(t - expected[bestAny].due)) bestAny = i;
        if (!e.wrongTried && (bestAnyFresh < 0 || d < Math.abs(t - expected[bestAnyFresh].due))) bestAnyFresh = i;
      }
    }
    if (best >= 0) {
      const e = expected[best];
      e.status = 'matched';
      const timingMs = Math.round((t - e.due) * 10) / 10;
      const result: MatchResultKind = Math.abs(timingMs) <= windows.correctMs ? 'correct' : timingMs < 0 ? 'early' : 'late';
      emit({ scoreNoteId: e.note.id, playedIndex, result, timingMs }, e.pass, out);
      advanceFirstOpen();
      markCompletePasses();
      return;
    }
    if (otherHandNow(p.pitch, t)) return;
    const w = bestAnyFresh >= 0 ? bestAnyFresh : bestAny;
    if (w >= 0) {
      const e = expected[w];
      e.wrongTried = true;
      emit({ scoreNoteId: e.note.id, playedIndex, result: 'wrong', timingMs: Math.round((t - e.due) * 10) / 10 }, e.pass, out);
      return;
    }
    emit({ playedIndex, result: 'extra' }, passAt(t), out);
  };

  const onNoteWait = (p: PlayedNote, playedIndex: number, out: MatchRecord[]) => {
    if (!started) start(p.onMs);
    if (waitFinished) {
      emit({ playedIndex, result: 'extra' }, waitPass, out);
      return;
    }
    if (!pending.has(p.pitch) && !restart?.left.has(p.pitch) && otherHandHere(p.pitch)) return;
    if (wantsRestart(p, playedIndex)) {
      // The unfinished pass stays incomplete; the notes that led here open a new one.
      const notes = restart!.notes;
      restart = undefined;
      waitPass++;
      ensurePassEntry(waitPass, notes[0].p.onMs);
      for (let c = 0; c < 2; c++) {
        for (const n of chords[c]) {
          const by = notes.find((x) => x.chord === c && x.p.pitch === n.pitch);
          emit({ scoreNoteId: n.id, playedIndex: by?.playedIndex, result: 'correct' }, waitPass, out);
        }
      }
      chordIdx = 2;
      loadChord();
      return;
    }
    const list = pending.get(p.pitch);
    if (list?.length) {
      // One key press satisfies every expected note of that pitch in the chord (e.g. both hands on C4).
      for (const n of list) emit({ scoreNoteId: n.id, playedIndex, result: 'correct' }, waitPass, out);
      pending.delete(p.pitch);
      if (pending.size === 0) {
        passes[waitPass].complete = chordIdx === chords.length - 1;
        chordIdx++;
        if (chordIdx >= chords.length) {
          if (loop) {
            chordIdx = 0;
            waitPass++;
            ensurePassEntry(waitPass, p.onMs);
          } else {
            waitFinished = true;
          }
        }
        if (!waitFinished) loadChord();
      }
      return;
    }
    const chord = chords[chordIdx] ?? [];
    // Re-striking a pitch of this chord that was already satisfied is harmless.
    if (chord.some((n) => n.pitch === p.pitch)) return;
    const target = [...pending.values()][0]?.[0];
    emit({ scoreNoteId: target?.id, playedIndex, result: 'wrong' }, waitPass, out);
  };

  const onNote = (p: PlayedNote): MatchRecord[] => {
    const out: MatchRecord[] = [];
    const playedIndex = played.length;
    played.push(p);
    lastTime = Math.max(lastTime, p.onMs);
    if (mode === 'playalong') onNotePlayAlong(p, playedIndex, out);
    else if (mode === 'wait') onNoteWait(p, playedIndex, out);
    return out;
  };

  const positionAt = (now: number): number => {
    if (mode === 'wait') {
      const c = chords[Math.min(chordIdx, chords.length - 1)];
      return waitFinished ? rangeEndBeat : (c?.[0].onsetBeats ?? rangeStartBeat);
    }
    if (!started) return rangeStartBeat;
    let rel = now - t0;
    if (loop && rel > 0) rel %= passLenMs;
    return rangeStartBeat + msToBeats(rel, bpm);
  };

  const lastComplete = () => passes.reduce((a, p) => (p.complete ? p.pass : a), -1);

  const otherIn = (p: number) => [...otherPlayed].filter((k) => k.startsWith(`${p}:`)).map((k) => k.slice(`${p}:`.length));

  const getState = (): MatcherState => {
    if (mode === 'wait' || mode === 'free') {
      const chord = waitFinished ? [] : (chords[chordIdx] ?? []);
      const beat = positionAt(lastTime);
      return {
        mode, started, finished: mode === 'wait' && waitFinished, pass: waitPass, lastComplete: lastComplete(), cursor: chordIdx,
        measure: chord[0]?.measure ?? (waitFinished ? toBar : fromBar), beat, expected: chord,
        pendingPitches: [...pending.keys()].sort((a, b) => a - b), otherPlayed: otherIn(waitPass), lastTimeMs: lastTime,
      };
    }
    advanceFirstOpen();
    const next = expected[firstOpen];
    const chord = next ? expected.slice(firstOpen).filter((e) => e.status === 'pending' && Math.abs(e.due - next.due) < 1).map((e) => e.note) : [];
    const beat = positionAt(lastTime);
    const finished = started && !loop && expected.length > 0 && firstOpen >= expected.length;
    return {
      mode, started, finished, pass: passAt(lastTime), lastComplete: lastComplete(), cursor: firstOpen,
      measure: Math.min(toBar, Math.max(fromBar, measureAtBeat(song, beat))), beat, expected: chord,
      pendingPitches: chord.map((n) => n.pitch), otherPlayed: otherIn(passAt(lastTime)), lastTimeMs: lastTime,
    };
  };

  const getResults = (): MatcherResults => {
    const counts = countRecords(records);
    const judged = otherNotes.filter((n) => n.onsetBeats <= lastOnset0 + 0.05).map((n) => n.id);
    const done = passes.filter((p) => p.complete).map((p) => p.pass);
    const otherHand = { played: done.reduce((a, p) => a + judged.filter((id) => otherPlayed.has(`${p}:${id}`)).length, 0), expected: judged.length * done.length };
    return { otherHand, records: [...records], played: [...played], passes: passes.map((p) => ({ ...p, counts: { ...p.counts } })), counts, accuracy: accuracyOf(counts), noteStatus: { ...noteStatus } };
  };

  return {
    song, settings, windows, start, onNote, tick, positionAt,
    get state() { return getState(); },
    get results() { return getResults(); },
  };
}
