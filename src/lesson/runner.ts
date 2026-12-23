// Performs a lesson: says the step, plays or listens, judges, and goes on to the next one by itself.
// No DOM and no audio in here; those come in as `deps`, so a whole lesson can be tested.
import { beatsToMs, msToBeats, playableNotes } from '../core/music';
import { signOverlooked } from '../core/spelling';
import type { Hand, MatchRecord, MatchResultKind, PlayedNote, Session, Song } from '../core/types';
import { createMatcher, type Matcher } from '../matcher/matcher';
import { createSessionRecorder, type SessionRecorder } from '../matcher/session';
import { addRecords, countRecords, type MatchCounts } from '../matcher/matcher';
import type { InputEvent } from '../midi/events';
import { countInOf, createOpeningDetector, openingPitches } from '../ui/practice/runHelpers';
import { createLesson, type LessonEngine } from './engine';
import { gradeAttempt } from './grade';
import { inBars } from './sections';
import type { LessonCommand, LessonSave, LessonStep, Outcome, Phrase, SectionState } from './types';

/** speaking: instructions. listening: the coach plays. ready: waiting for the first note. */
export type LessonPhase = 'speaking' | 'listening' | 'ready' | 'countin' | 'playing' | 'ended';

/** A wrong key, for showing what was played. `beat`: where in the music. */
export type WrongNote = { id: number; pitch: number; beat: number; /** The hand being practised, when it is one. */ hand?: Hand; /** When the key was let go; not set while it is down. */ offMs?: number };

export type LessonView = {
  phase: LessonPhase;
  step: LessonStep;
  sections: readonly SectionState[];
  section: number;
  finished: boolean;
  /** Next chord to play, for the cursor and the key hint. */
  beat: number;
  expected: readonly number[];
  noteStatus: Readonly<Record<string, MatchResultKind>>;
  wrongNotes: readonly WrongNote[];
  /** The key next to a right one was played, and that one has not been found yet. */
  slip?: { played: number; wanted: number };
  /** Notes of these names (pitch modulo 12) get their flat or sharp written beside them: the player overlooked it. */
  remind: readonly number[];
  /** Which repeat is being played (0-based). */
  round: number;
  /** With the metronome: so many beats until it goes straight back to the first bar. */
  backIn?: number;
  /** Changes when the marks have to be wiped. */
  epoch: number;
  countIn: number;
  /** The player is stuck on this chord: show the keys. */
  stuck: boolean;
  last?: { outcome: Outcome; step: LessonStep; counts: MatchCounts };
  taps: number;
};

export type DemoNote = { pitch: number; atMs: number; durationMs: number };

export type LessonDeps = {
  now(): number;
  /** Speak, then call `done` (also when there is no sound). Returns a function that stops it without calling `done`. */
  say(phrases: Phrase[], done: () => void): () => void;
  /** Play notes at times on the `now` clock. Returns a function that stops them. */
  play(notes: DemoNote[]): () => void;
  metronome(o: { firstBeatMs: number; bpm: number; beatsPerBar: number; maxClicks: number }): () => void;
  /** Every judged attempt, to be saved. */
  onAttempt?(session: Session, save: LessonSave): void;
  onChange(v: LessonView): void;
};

export type LessonOptions = {
  /** The key that gives commands, unless the song uses it. */
  coachKey?: number;
  /** Explain the coach key before the first exercise. */
  explainKeys?: boolean;
  timingWindowScale?: number;
  missGraceMs?: number;
};

const TICK_MS = 30;
/** Taps on the coach key this close together belong to one command. */
export const TAP_WINDOW_MS = 650;
const TAP_COMMANDS: LessonCommand[] = ['show', 'easier', 'skip'];
/** Stuck on a chord this long, or after this many wrong keys: show the keys. */
export const HINT_MS = 6000;
const HINT_WRONGS = 3;
/** So many wrong keys on one chord: the coach steps in and plays it. */
const GIVE_UP_WRONGS = 9;
/** Silence in the middle of an exercise: the player has left the piano. The exercise starts over when they are back. */
export const AWAY_MS = 25000;
const EARLY_NOTES_MS = 600;
const END_WAIT_MS = 3000;
const START_ANYWAY_KEYS = 3;
const AFTER_ATTEMPT_MS = 450;
/** Always a little early or late (sound delay, the way somebody plays): up to this much is allowed for. */
const MAX_OFFSET_MS = 120;
/** With this share of the other hand played too, one hand is no longer the exercise. */
const BOTH_HANDS = 0.7;
/** The reminder of a flat or sharp goes away after the note was right this many times in a row. */
const REMIND_RIGHTS = 3;
/** "And again!" is said this long before the repeat starts. */
const AGAIN_MS = 850;
const BREAK_AFTER_MS = 20 * 60000;

/** Notes with their full length: a tied note sounds through its continuations. */
export function demoNotes(song: Song, step: Pick<LessonStep, 'bars' | 'hands' | 'tempoPct'>, startMs: number): { notes: DemoNote[]; endMs: number } {
  const bpm = (song.tempoBpm * step.tempoPct) / 100;
  const first = song.measures.find((m) => m.index === step.bars[0])!;
  const last = song.measures.find((m) => m.index === step.bars[1])!;
  const end = last.startBeats + last.lengthBeats;
  const ties = song.notes.filter((n) => n.tiedFromPrevious);
  const notes = playableNotes(song, step.hands).filter((n) => inBars(n.measure, step.bars)).map((n) => {
    let off = n.onsetBeats + n.durationBeats;
    for (let t; (t = ties.find((x) => x.pitch === n.pitch && x.hand === n.hand && Math.abs(x.onsetBeats - off) < 0.02)); ) off += Math.max(0.05, t.durationBeats);
    return { pitch: n.pitch, atMs: startMs + beatsToMs(n.onsetBeats - first.startBeats, bpm), durationMs: beatsToMs(Math.min(off, end) - n.onsetBeats, bpm) };
  });
  return { notes, endMs: startMs + beatsToMs(end - first.startBeats, bpm) };
}

type Attempt = {
  matcher: Matcher;
  recorder: SessionRecorder;
  records: MatchRecord[];
  t0: number;
  notes: number; // keys played
  lastNoteAt: number;
  /** Wait mode: when the cursor last moved, and wrong keys since. */
  movedAt: number;
  cursor: number;
  wrongs: number;
  missedInRow: number;
  /** Which key press each mark in the view stands for. */
  markOf: Map<number, number>;
  /** The repeats that were announced. */
  announced: number;
};

export class LessonRunner {
  readonly engine: LessonEngine;
  private readonly song: Song;
  private readonly deps: LessonDeps;
  private readonly opts: LessonOptions;
  private view: LessonView;
  private cancel: (() => void)[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private later?: ReturnType<typeof setTimeout>;
  private tapTimer?: ReturnType<typeof setTimeout>;
  private attempt?: Attempt;
  private demo?: { startMs: number; endMs: number; bpm: number };
  private opening: ReturnType<typeof createOpeningDetector> = () => undefined;
  private readySince = 0;
  /** Keys pressed while waiting for the first note. */
  private early: PlayedNote[] = [];
  /** The other hand's first keys, before the hand being practised has begun. */
  private otherEarly: PlayedNote[] = [];
  private otherOpening: ReadonlySet<number> = new Set();
  /** How early (-) or late (+) the player usually is, from the exercises with the metronome so far. */
  private offsetMs = 0;
  private wrongId = 0;
  /** Overlooked flats and sharps (pitch modulo 12), with how often they still have to be right. */
  private overlooked = new Map<number, number>();
  /** Say this many times that a key starts the count-in; after that, it is only on the screen. */
  private explainReady = 2;
  private reminded = false;
  private taps = 0;
  private tapsIgnoredUntil = 0;
  private worked = 0;
  private breakSaid = false;
  private stopped = false;
  /** Undefined when the song needs that key itself. */
  readonly coachKey?: number;

  constructor(song: Song, deps: LessonDeps, opts: LessonOptions = {}, saved?: LessonSave) {
    this.song = song;
    this.deps = deps;
    this.opts = opts;
    this.engine = createLesson(song, saved);
    this.coachKey = opts.coachKey !== undefined && song.notes.some((n) => n.pitch === opts.coachKey) ? undefined : opts.coachKey;
    this.view = { phase: 'speaking', step: this.engine.step, sections: this.engine.sections, section: this.engine.section, finished: false, beat: 0, expected: [], noteStatus: {}, wrongNotes: [], remind: [], round: 0, epoch: 0, countIn: 0, stuck: false, taps: 0 };
  }

  start() {
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.begin(this.engine.step, this.opts.explainKeys && this.coachKey !== undefined ? [{ id: 'keys' }] : []);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.tapTimer);
    this.quiet();
    this.attempt = undefined;
    this.set({ phase: 'ended' });
  }

  command(c: LessonCommand) {
    if (this.stopped) return;
    this.quiet();
    this.attempt = undefined;
    this.begin(this.engine.command(c));
  }

  private get canSkipListening() {
    return this.view.phase === 'listening' || (this.view.phase === 'speaking' && this.view.step.kind === 'listen' && !this.later);
  }

  /** Straight from the coach's example to the player's turn, without another word. `n`: the key that asked for it may be the first note. */
  skipListening(n?: PlayedNote) {
    if (this.stopped || !this.canSkipListening) return;
    this.quiet();
    this.begin(this.engine.next());
    if (n && this.view.step.kind === 'tempo') {
      this.quiet();
      return this.beginTempo();
    }
    this.ready();
    if (n && this.view.expected.includes(n.pitch)) this.input({ type: 'noteon', note: n, rawMs: n.onMs, source: 'midi' });
  }

  /** The player is ready for the count-in (the button; any piano key does the same). */
  countMeIn() {
    if (this.stopped || this.view.phase !== 'ready' || this.view.step.kind !== 'tempo') return;
    this.quiet();
    this.beginTempo();
  }

  input(e: InputEvent) {
    if (this.stopped) return;
    if (e.type === 'noteoff') {
      this.attempt?.recorder.addNoteOff(e.pitch, e.ms);
      const letGo = (w: WrongNote) => w.pitch === e.pitch && w.offMs === undefined;
      if (this.view.wrongNotes.some(letGo)) this.set({ wrongNotes: this.view.wrongNotes.map((w) => (letGo(w) ? { ...w, offMs: this.deps.now() } : w)) });
    }
    if (e.type === 'pedal') this.attempt?.recorder.addPedal({ ms: e.ms, down: e.down });
    if (e.type !== 'noteon') return;
    if (this.coachKey !== undefined && e.note.pitch === this.coachKey) return this.tap();
    const { phase, step } = this.view;
    if (phase === 'playing' || phase === 'countin') {
      if (this.attempt) this.note(e.note);
      return;
    }
    // Any key while the coach plays: heard enough. Before that, only the opening counts: other keys may be left over from the last exercise.
    if (this.canSkipListening) {
      if (phase === 'listening' || this.opening(e.note)) this.skipListening(e.note);
      return;
    }
    if (phase === 'ready' && step.kind === 'tempo') return this.countMeIn();
    // The first notes start the exercise, also in the middle of the coach's sentence.
    if (phase === 'ready' || (phase === 'speaking' && step.kind !== 'listen' && !this.later)) {
      if (this.otherOpening.has(e.note.pitch)) {
        this.otherEarly = [...this.otherEarly.filter((x) => e.note.onMs - x.onMs < 5000), e.note];
        return;
      }
      const got = this.opening(e.note) ?? (phase === 'ready' ? this.tryingToStart(e.note) : undefined);
      if (!got) return;
      this.quiet();
      if (step.kind === 'notes') this.beginNotes(got);
      else this.beginTempo();
    }
  }

  /**
   * Somebody who does not know the piece may miss the first chord. Once the coach waits for them, one right key or
   * a few wrong ones are a start too; otherwise nothing would happen however long they tried.
   */
  private tryingToStart(n: PlayedNote): PlayedNote[] | undefined {
    this.early = [...this.early.filter((x) => n.onMs - x.onMs < 5000), n];
    return this.view.expected.includes(n.pitch) || this.early.length >= START_ANYWAY_KEYS ? this.early : undefined;
  }

  // ---- steps

  private set(patch: Partial<LessonView>) {
    this.view = { ...this.view, ...patch };
    this.deps.onChange(this.view);
  }
  private quiet() {
    for (const c of this.cancel.splice(0)) c();
    clearTimeout(this.later);
    this.later = undefined;
    this.demo = undefined;
  }

  private begin(step: LessonStep, extra: Phrase[] = []) {
    const say = [...step.say.slice(0, 1), ...extra, ...step.say.slice(1)];
    if (this.worked >= BREAK_AFTER_MS && !this.breakSaid) {
      this.breakSaid = true;
      say.unshift({ id: 'break' });
    }
    if (step.kind === 'tempo' && this.explainReady > 0) {
      this.explainReady--;
      say.push({ id: 'press-key' });
    }
    this.reminded = false;
    const first = playableNotes(this.song, step.hands).filter((n) => inBars(n.measure, step.bars));
    const beat = first[0]?.onsetBeats ?? 0;
    const pitches = openingPitches(this.song, step.hands, step.bars);
    this.opening = createOpeningDetector(pitches);
    this.otherEarly = [];
    this.otherOpening = new Set(step.hands === 'both' ? [] : playableNotes(this.song, step.hands === 'L' ? 'R' : 'L')
      .filter((n) => inBars(n.measure, step.bars) && n.onsetBeats <= beat + 0.05 && !pitches.includes(n.pitch)).map((n) => n.pitch));
    this.set({
      phase: 'speaking', step, sections: this.engine.sections, section: this.engine.section, finished: this.engine.finished,
      beat, expected: pitches, noteStatus: {}, wrongNotes: [], slip: undefined, round: 0, backIn: undefined, epoch: this.view.epoch + 1, countIn: 0, stuck: false,
    });
    this.cancel.push(this.deps.say(say, () => {
      if (this.stopped || this.view.step !== step || this.view.phase !== 'speaking') return;
      if (step.kind === 'listen') this.beginDemo(step);
      else this.ready(); // also before the metronome: the player says when
    }));
  }

  private ready() {
    this.quiet();
    this.attempt = undefined;
    this.readySince = this.deps.now();
    this.early = [];
    this.set({ phase: 'ready', countIn: 0, stuck: false });
  }

  private beginDemo(step: LessonStep) {
    const startMs = this.deps.now() + 400;
    const { notes, endMs } = demoNotes(this.song, step, startMs);
    this.demo = { startMs, endMs, bpm: (this.song.tempoBpm * step.tempoPct) / 100 };
    this.cancel.push(this.deps.play(notes));
    this.set({ phase: 'listening' });
  }

  private newAttempt(t0: number): Attempt {
    const { step } = this.view;
    const settings = { mode: step.kind === 'notes' ? 'wait' : 'playalong', hands: step.hands, tempoPct: step.tempoPct, loop: step.bars } as const;
    const matcher = createMatcher(this.song, { ...settings, loop: [...step.bars] }, { timingWindowScale: this.opts.timingWindowScale, missGraceMs: this.opts.missGraceMs, followOn: true });
    matcher.start(step.kind === 'tempo' ? t0 + this.offsetMs : t0);
    const now = this.deps.now();
    return (this.attempt = { matcher, recorder: createSessionRecorder(this.song.id, { ...settings, loop: [...step.bars] }), records: [], t0, notes: 0, lastNoteAt: now, movedAt: now, cursor: 0, wrongs: 0, missedInRow: 0, markOf: new Map(), announced: 0 });
  }

  private beginNotes(opening: PlayedNote[]) {
    this.newAttempt(opening[0].onMs);
    this.set({ phase: 'playing' });
    const notes = [...this.otherEarly, ...opening].sort((a, b) => a.onMs - b.onMs);
    this.otherEarly = [];
    for (const n of notes) if (this.attempt) this.note(n);
  }

  private beginTempo() {
    const { step } = this.view;
    const bpm = (this.song.tempoBpm * step.tempoPct) / 100;
    const { beatsPerBar, clickMs, clicks } = countInOf(this.song.measures.find((m) => m.index === step.bars[0]), bpm);
    const first = this.deps.now() + 150;
    const t0 = first + clicks * clickMs;
    this.newAttempt(t0);
    this.cancel.push(this.deps.metronome({ firstBeatMs: first, bpm: 60000 / clickMs, beatsPerBar, maxClicks: clicks + Math.round((this.passMs() * step.reps) / clickMs) }));
    this.set({ phase: 'countin', countIn: clicks });
  }

  private passMs(): number {
    const { step } = this.view;
    const a = this.song.measures.find((m) => m.index === step.bars[0])!;
    const b = this.song.measures.find((m) => m.index === step.bars[1])!;
    return beatsToMs(b.startBeats + b.lengthBeats - a.startBeats, (this.song.tempoBpm * step.tempoPct) / 100);
  }

  // ---- while playing

  private note(n: PlayedNote) {
    const a = this.attempt!;
    if (this.view.step.kind === 'tempo' && n.onMs < a.t0 - EARLY_NOTES_MS) return; // playing around in the count-in
    a.recorder.addNoteOn(n);
    a.notes++;
    a.lastNoteAt = this.deps.now();
    this.judged(a.matcher.onNote(n), n);
  }

  private judged(records: MatchRecord[], played?: PlayedNote) {
    const a = this.attempt!;
    const { step } = this.view;
    const st = a.matcher.state;
    const mine = records.filter((r) => (r.pass ?? 0) < step.reps);
    addRecords(a.records, mine);
    a.recorder.addMatches(mine);
    const now = this.deps.now();
    // after a mistake, earlier keys can be judged again as well
    const key = played ? a.matcher.results.played.length - 1 : -1;
    const miss = mine.find((r) => r.playedIndex === key && (r.result === 'wrong' || r.result === 'extra'));
    if (step.kind === 'notes') {
      const at = st.pass * 10000 + st.cursor;
      if (at !== a.cursor) {
        a.cursor = at;
        a.movedAt = now;
        a.wrongs = 0;
        if (this.view.slip) this.view = { ...this.view, slip: undefined };
      } else if (miss) a.wrongs++;
    } else for (const r of mine) {
      if (r.result === 'missed') a.missedInRow++;
      else if (r.result !== 'wrong' && r.result !== 'extra') a.missedInRow = 0;
    }

    const right = new Set(mine.filter((r) => r.result === 'correct').map((r) => r.playedIndex));
    if (this.view.wrongNotes.some((w) => right.has(a.markOf.get(w.id)))) this.view = { ...this.view, wrongNotes: this.view.wrongNotes.filter((w) => !right.has(a.markOf.get(w.id))) };
    if (played && miss) {
      const beat = this.song.notes.find((n) => n.id === miss.scoreNoteId)?.onsetBeats ?? a.matcher.positionAt(played.onMs);
      // the same slip again takes the place of the old mark
      const others = this.view.wrongNotes.filter((w) => w.pitch !== played.pitch || Math.abs(w.beat - beat) > 0.05);
      this.view = { ...this.view, wrongNotes: [...others, { id: ++this.wrongId, pitch: played.pitch, beat, hand: step.hands === 'both' ? undefined : step.hands }] };
      a.markOf.set(this.wrongId, key);
      const meant = step.kind === 'notes' ? st.pendingPitches : playableNotes(this.song, step.hands).filter((n) => miss.scoreNoteId && Math.abs(n.onsetBeats - beat) < 0.05).map((n) => n.pitch);
      const sign = meant.find((p) => signOverlooked(this.song, played.pitch, p));
      if (sign !== undefined) this.overlooked.set(sign % 12, REMIND_RIGHTS);
      const wanted = sign ?? (step.kind === 'notes' ? meant.find((p) => Math.abs(p - played.pitch) === 1) : undefined);
      if (wanted !== undefined) this.view = { ...this.view, slip: { played: played.pitch, wanted } };
    }

    for (const r of mine) {
      if (r.playedIndex !== key || r === miss) continue;
      const pc = played!.pitch % 12;
      const left = this.overlooked.get(pc);
      if (left === undefined) continue;
      if (left > 1) this.overlooked.set(pc, left - 1);
      else this.overlooked.delete(pc);
      break;
    }
    if (this.overlooked.size !== this.view.remind.length || this.view.remind.some((pc) => !this.overlooked.has(pc))) this.view = { ...this.view, remind: [...this.overlooked.keys()] };
    if (step.kind === 'notes' && st.pass < step.reps) this.view = { ...this.view, round: st.pass };

    const again = mine.some((r) => (r.pass ?? 0) > 0) && !a.records.slice(0, -mine.length).some((r) => (r.pass ?? 0) > 0);
    if (st.lastComplete >= step.reps - 1) {
      this.paint(mine, again, {});
      return this.finish(false);
    }
    const next = st.expected[0];
    this.paint(mine, again, {
      beat: next?.onsetBeats ?? st.beat,
      expected: st.pendingPitches,
      stuck: step.kind === 'notes' && (a.wrongs >= HINT_WRONGS || now - a.movedAt >= HINT_MS),
    });
    if (step.kind === 'notes' && a.wrongs >= GIVE_UP_WRONGS) this.finish(true);
  }

  private paint(records: MatchRecord[], wipe: boolean, patch: Partial<LessonView>) {
    let status = this.view.noteStatus;
    const others = (this.attempt?.matcher.state.otherPlayed ?? []).filter((id) => wipe || !status[id]);
    if (wipe || others.length || records.some((r) => r.scoreNoteId)) {
      const next: Record<string, MatchResultKind> = wipe ? {} : { ...status };
      for (const r of records) if (r.scoreNoteId) next[r.scoreNoteId] = r.result;
      for (const id of others) next[id] = 'correct';
      status = next;
    }
    this.set({ ...patch, ...(wipe ? { wrongNotes: [] } : {}), noteStatus: status, epoch: this.view.epoch + (wipe ? 1 : 0) });
  }

  private finish(stopped: boolean) {
    const a = this.attempt!;
    const { step } = this.view;
    const session = a.recorder.finish();
    this.attempt = undefined;
    this.quiet();
    this.worked += Math.max(0, this.deps.now() - a.t0);
    const outcome = gradeAttempt(this.song, step, { records: a.records, played: session.played, stopped, timingWindowScale: this.opts.timingWindowScale });
    const other = a.matcher.results.otherHand;
    if (!stopped && other.expected >= 2 && other.played >= BOTH_HANDS * other.expected && other.wrong <= (1 - BOTH_HANDS) * other.expected) outcome.bothHands = true;
    const offsets = a.records.flatMap((r) => (r.timingMs !== undefined && r.result !== 'wrong' ? [r.timingMs] : [])).sort((x, y) => x - y);
    if (step.kind === 'tempo' && offsets.length >= 6) this.offsetMs = Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, this.offsetMs + offsets[offsets.length >> 1]));
    const next = this.engine.next(outcome);
    this.deps.onAttempt?.(session, this.engine.save());
    this.set({ phase: 'speaking', last: { outcome, step, counts: countRecords(a.records) }, countIn: 0, stuck: false, backIn: undefined });
    // let the last chord ring, and the marks be seen
    this.later = setTimeout(() => {
      this.later = undefined;
      this.begin(next);
    }, AFTER_ATTEMPT_MS);
  }

  /** The player went away: start this exercise over when they are back. */
  private away() {
    this.attempt = undefined;
    this.quiet();
    const { step } = this.view;
    this.opening = createOpeningDetector(openingPitches(this.song, step.hands, step.bars));
    const first = playableNotes(this.song, step.hands).find((n) => inBars(n.measure, step.bars));
    this.set({ noteStatus: {}, wrongNotes: [], slip: undefined, round: 0, backIn: undefined, epoch: this.view.epoch + 1, beat: first?.onsetBeats ?? 0, expected: openingPitches(this.song, step.hands, step.bars) });
    this.ready();
    this.remind();
  }
  private remind() {
    if (this.reminded) return;
    this.reminded = true;
    this.cancel.push(this.deps.say([{ id: this.view.step.kind === 'tempo' ? 'waiting-count' : 'waiting' }], () => undefined));
  }

  /** With the metronome the repeat follows without a stop: count down to it, and say so just before. */
  private announceRepeat(a: Attempt, now: number) {
    const { step } = this.view;
    if (step.reps < 2) return;
    const pass = this.passMs();
    const round = Math.min(step.reps - 1, Math.floor((now - a.t0) / pass));
    const left = (round + 1) * pass - (now - a.t0);
    const { clickMs } = countInOf(this.song.measures.find((m) => m.index === step.bars[0]), (this.song.tempoBpm * step.tempoPct) / 100);
    const beats = Math.ceil(left / clickMs);
    const backIn = round < step.reps - 1 && beats <= 4 ? beats : undefined;
    if (backIn !== this.view.backIn || round !== this.view.round) this.set({ backIn, round });
    if (backIn !== undefined && left <= AGAIN_MS && a.announced <= round) {
      a.announced = round + 1;
      this.cancel.push(this.deps.say([{ id: 'and-again' }], () => undefined));
    }
  }

  /** Only the last chord, or the one before it, is left to play. */
  private nearEnd(a: Attempt): boolean {
    const { step } = this.view;
    const st = a.matcher.state;
    const at = st.expected[0]?.onsetBeats;
    if (at === undefined || st.pass < step.reps - 1) return false;
    const later = playableNotes(this.song, step.hands).filter((n) => inBars(n.measure, step.bars) && n.onsetBeats > at + 0.05);
    return new Set(later.map((n) => Math.round(n.onsetBeats * 48))).size <= 1;
  }

  private tick() {
    const now = this.deps.now();
    const { phase, step } = this.view;
    if (phase === 'listening' && this.demo) {
      const d = this.demo;
      if (now >= d.endMs + 300) {
        this.quiet();
        return this.begin(this.engine.next());
      }
      const start = this.song.measures.find((m) => m.index === step.bars[0])!.startBeats;
      const at = start + msToBeats(now - d.startMs, d.bpm);
      const sounding = playableNotes(this.song, step.hands).filter((n) => inBars(n.measure, step.bars) && n.onsetBeats <= at + 1e-6);
      const beat = sounding[sounding.length - 1]?.onsetBeats;
      if (beat !== undefined && beat !== this.view.beat) this.set({ beat, expected: sounding.filter((n) => Math.abs(n.onsetBeats - beat) < 0.05).map((n) => n.pitch) });
      return;
    }
    if (phase === 'ready') {
      if (now - this.readySince >= AWAY_MS) this.remind();
      return;
    }
    const a = this.attempt;
    if (!a) return;
    if (step.kind === 'notes') {
      if (!this.view.stuck && now - a.movedAt >= HINT_MS) this.set({ stuck: true });
      // Slipped at the very end and stopped there: that was the end of the exercise.
      if (a.wrongs && now - a.lastNoteAt >= END_WAIT_MS && this.nearEnd(a)) return this.finish(false);
      if (now - a.lastNoteAt >= AWAY_MS) this.away();
      return;
    }
    if (now < a.t0) {
      const bar = this.song.measures.find((m) => m.index === step.bars[0]);
      const { clickMs, clicks } = countInOf(bar, (this.song.tempoBpm * step.tempoPct) / 100);
      const left = Math.min(clicks, Math.ceil((a.t0 - now) / clickMs));
      if (left !== this.view.countIn) this.set({ countIn: left });
      return;
    }
    if (phase === 'countin') this.set({ phase: 'playing', countIn: 0 });
    this.announceRepeat(a, now);
    const records = a.matcher.tick(now);
    if (records.length || a.matcher.state.lastComplete >= step.reps - 1) this.judged(records);
    if (this.attempt !== a) return;
    const quietFor = now - Math.max(a.lastNoteAt, a.t0);
    if (quietFor < 3500 || a.missedInRow < 3) return;
    if (!a.notes) this.away(); // was not ready for the count-in
    else this.finish(true); // lost the thread
  }

  // ---- the coach key

  private tap() {
    const now = this.deps.now();
    // During the example, one tap means "let me play". Taps that follow it at once are the same wish.
    if (this.canSkipListening) {
      this.tapsIgnoredUntil = now + TAP_WINDOW_MS;
      return this.skipListening();
    }
    if (now < this.tapsIgnoredUntil) {
      this.tapsIgnoredUntil = now + TAP_WINDOW_MS;
      return;
    }
    this.taps++;
    this.quiet();
    this.attempt = undefined;
    clearTimeout(this.tapTimer);
    this.set({ taps: this.taps, phase: 'speaking' });
    this.later = setTimeout(() => undefined, TAP_WINDOW_MS); // no exercise starts while tapping
    this.tapTimer = setTimeout(() => {
      const c = TAP_COMMANDS[Math.min(this.taps, TAP_COMMANDS.length) - 1];
      this.taps = 0;
      this.set({ taps: 0 });
      this.command(c);
    }, TAP_WINDOW_MS);
  }
}
