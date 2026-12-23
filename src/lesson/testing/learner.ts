// A simulated piano learner, for checking the coach's decisions. This is NOT evidence about real people: it
// shows how the algorithm behaves for learners with different weaknesses, under different assumptions about learning.
//
// Skill per bar: one number per hand plus one for putting the hands together, on a log scale of difficulty.
// A note comes out right with probability sigmoid(skill - demand); demand grows with note density and tempo.
import { beatsToMs, groupChords, playableNotes } from '../../core/music';
import type { MatchRecord, PlayedNote, Song } from '../../core/types';
import { createMatcher } from '../../matcher/matcher';
import { gradeAttempt } from '../grade';
import { inBars } from '../sections';
import type { LessonStep, Outcome } from '../types';

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How practice turns into skill: the assumption the results hang on, so several are tried. */
export type LearningModel = {
  name: string;
  /** Gain of one attempt at a bar, given the chance p of a note coming out right. */
  gain(p: number): number;
  /** Hands-separate practice counts this much towards that hand's part when both play. */
  transfer: number;
  /** Practising both hands teaches each hand's notes this well. */
  split: number;
  /** Long passages teach less per bar: by the end, the slip in bar 2 is forgotten (4 bars: all of it, 16 bars: half). */
  focus?: boolean;
};
export const MODELS: LearningModel[] = [
  { name: 'challenge', gain: (p) => 4 * p * (1 - p) + 0.15, transfer: 1, split: 0.6 }, // most when neither easy nor hopeless
  { name: 'correct', gain: (p) => 1.3 * p * p, transfer: 1, split: 0.6 }, // only right repetitions teach
  { name: 'any', gain: () => 0.7, transfer: 1, split: 0.6 }, // every repetition teaches the same
  { name: 'weak-transfer', gain: (p) => 4 * p * (1 - p) + 0.15, transfer: 0.4, split: 1 }, // hands alone hardly helps
  { name: 'focus', gain: (p) => 1.3 * p * p, transfer: 1, split: 0.6, focus: true }, // right repetitions of short passages teach
];

export type LearnerProfile = { name: string; R: number; L: number; both: number; rate: number; timingMs: number; hardBars: number };
export const PROFILES: LearnerProfile[] = [
  { name: 'beginner', R: 0.2, L: -0.2, both: -1, rate: 0.35, timingMs: 55, hardBars: 0.2 },
  { name: 'weak left hand', R: 1.4, L: -0.6, both: -0.2, rate: 0.35, timingMs: 45, hardBars: 0.2 },
  { name: 'coordination', R: 1.2, L: 1, both: -1.6, rate: 0.35, timingMs: 45, hardBars: 0.2 },
  { name: 'few hard bars', R: 2, L: 1.8, both: 1.4, rate: 0.35, timingMs: 40, hardBars: 0.3 },
  { name: 'unsteady', R: 1.5, L: 1.2, both: 0.5, rate: 0.35, timingMs: 100, hardBars: 0.1 },
  { name: 'slow learner', R: 0, L: -0.3, both: -1, rate: 0.18, timingMs: 65, hardBars: 0.2 },
  { name: 'knows it', R: 5, L: 5, both: 5, rate: 0.35, timingMs: 25, hardBars: 0 },
];

const MAX_SKILL = 6;
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export type Practice = Pick<LessonStep, 'kind' | 'bars' | 'hands' | 'tempoPct'> & { reps?: number };

export class Learner {
  readonly skill = new Map<number, { R: number; L: number; both: number }>();
  readonly song: Song;
  readonly profile: LearnerProfile;
  readonly model: LearningModel;
  /** So many wrong among the last eight notes, and the learner cannot keep going with the metronome (9: always carries on). */
  readonly fallsOutAt: number;
  private readonly rand: () => number;
  private readonly density = new Map<string, number>();
  constructor(song: Song, profile: LearnerProfile, model: LearningModel, seed: number, fallsOutAt = 5) {
    this.fallsOutAt = fallsOutAt;
    this.song = song;
    this.profile = profile;
    this.model = model;
    this.rand = rng(seed);
    for (const m of song.measures) {
      const hard = this.rand() < profile.hardBars ? 1.8 : 0;
      const n = () => (this.rand() - 0.5) * 0.8;
      this.skill.set(m.index, { R: profile.R - hard + n(), L: profile.L - hard + n(), both: profile.both - hard + n() });
      for (const h of ['L', 'R', 'both'] as const) {
        const notes = playableNotes(song, h).filter((x) => x.measure === m.index);
        this.density.set(`${m.index}${h}`, notes.length / Math.max(1, m.lengthBeats)); // notes per beat
      }
    }
  }

  private gauss() {
    return Math.sqrt(-2 * Math.log(1 - this.rand())) * Math.cos(2 * Math.PI * this.rand());
  }

  /** Chance that a note of this bar and hand comes out right. */
  chance(bar: number, hand: 'L' | 'R', hands: LessonStep['hands'], tempoPct: number, ownPace: boolean): number {
    const s = this.skill.get(bar)!;
    const rate = ((this.density.get(`${bar}${hand}`) ?? 0) * this.song.tempoBpm * tempoPct) / 6000;
    // the player's own pace takes the time pressure away
    const demand = 1.2 * Math.log2(Math.max(0.25, rate)) - (ownPace ? 2.2 : 1);
    const together = hands === 'both' && (this.density.get(`${bar}L`) ?? 0) > 0 && (this.density.get(`${bar}R`) ?? 0) > 0;
    const level = together ? Math.min(s[hand], s.both) : s[hand];
    return sigmoid(level - demand);
  }

  /** Play the exercise once: the notes go through the real matcher and the real grading. */
  attempt(p: Practice, startMs = 0): { outcome: Outcome; ms: number; records: MatchRecord[] } {
    const { song } = this;
    const bpm = (song.tempoBpm * p.tempoPct) / 100;
    const once = playableNotes(song, p.hands).filter((n) => inBars(n.measure, p.bars));
    const lastBar = song.measures.find((x) => x.index === p.bars[1])!;
    const len = lastBar.startBeats + lastBar.lengthBeats - song.measures.find((x) => x.index === p.bars[0])!.startBeats;
    const reps = p.reps ?? 1;
    const notes = Array.from({ length: reps }, (_, k) => once.map((n) => ({ ...n, onsetBeats: n.onsetBeats + k * len }))).flat();
    const m = createMatcher(song, { mode: p.kind === 'notes' ? 'wait' : 'playalong', hands: p.hands, tempoPct: p.tempoPct, loop: p.bars });
    m.start(startMs);
    const start = song.measures.find((x) => x.index === p.bars[0])!.startBeats;
    const played: PlayedNote[] = [];
    let end: number;
    let stopped = false;
    if (p.kind === 'notes') {
      let t = startMs;
      let prev: number | undefined;
      let wrongs = 0;
      for (const chord of groupChords(notes)) {
        const c = Math.min(...chord.map((n) => this.chance(n.measure, n.hand, p.hands, 60, true)));
        const beats = prev === undefined ? 0 : chord[0].onsetBeats - prev;
        prev = chord[0].onsetBeats;
        // own pace: between a third of the tempo (hardly known) and the full tempo
        t += beatsToMs(beats, song.tempoBpm * (0.3 + 0.7 * c * c)) * (0.9 + 0.2 * this.rand());
        for (const n of chord) {
          while (this.rand() > this.chance(n.measure, n.hand, p.hands, 60, true) && wrongs < 200) {
            wrongs++;
            played.push({ pitch: n.pitch + (this.rand() < 0.5 ? 1 : -1) * (1 + Math.floor(this.rand() * 2)), velocity: 60, onMs: t });
            t += 500;
          }
          played.push({ pitch: n.pitch, velocity: 60, onMs: t });
          t += 8;
        }
        if (wrongs > 6 + notes.length) {
          stopped = true; // stuck: the screen ends such an attempt
          break;
        }
      }
      end = t + 600;
    } else {
      const recent: boolean[] = [];
      for (const n of notes) {
        const due = startMs + beatsToMs(n.onsetBeats - start, bpm);
        const ok = this.rand() < this.chance(n.measure, n.hand, p.hands, p.tempoPct, false);
        recent.push(ok);
        if (recent.length > 8) recent.shift();
        if (recent.filter((x) => !x).length >= this.fallsOutAt) {
          stopped = true; // lost the thread: stops playing
          break;
        }
        const on = due + 20 + this.gauss() * this.profile.timingMs;
        if (ok) played.push({ pitch: n.pitch, velocity: 60, onMs: on });
        else if (this.rand() < 0.5) played.push({ pitch: n.pitch + (this.rand() < 0.5 ? 2 : -2), velocity: 60, onMs: on });
      }
      end = startMs + beatsToMs(len * reps, bpm);
      if (stopped) end = Math.min(end, (played[played.length - 1]?.onMs ?? startMs) + 3000);
    }
    played.sort((a, b) => a.onMs - b.onMs);
    const records: MatchRecord[] = [];
    const add = (rs: MatchRecord[]) => records.push(...rs.filter((r) => (r.pass ?? 0) < reps));
    for (const n of played) add(m.onNote(n));
    if (p.kind === 'tempo') add(m.tick(end + 1200));
    const step = { ...p, reps, id: 0, purpose: 'learn', say: [] } as LessonStep;
    return { outcome: gradeAttempt(song, step, { records, played, stopped }), ms: end - startMs, records };
  }

  /** What the attempt taught. */
  learn(p: Practice, outcome?: Outcome) {
    for (let k = 0; k < (p.reps ?? 1); k++) this.learnOnce(p, outcome);
  }
  private learnOnce(p: Practice, outcome?: Outcome) {
    const long = this.model.focus ? Math.min(1, Math.sqrt(4 / (p.bars[1] - p.bars[0] + 1))) : 1;
    for (let b = p.bars[0]; b <= p.bars[1]; b++) {
      const s = this.skill.get(b);
      if (!s || (outcome?.stoppedAt !== undefined && b > outcome.stoppedAt)) continue;
      const up = (k: 'L' | 'R' | 'both', g: number) => {
        s[k] += this.profile.rate * long * g * (1 - s[k] / MAX_SKILL);
      };
      for (const h of ['L', 'R'] as const) {
        if (p.hands !== 'both' && p.hands !== h) continue;
        if (p.kind === 'listen') up(h, 0.3);
        else up(h, this.model.gain(this.chance(b, h, p.hands, p.tempoPct, p.kind === 'notes')) * (p.hands === 'both' ? this.model.split : this.model.transfer) * (p.kind === 'notes' ? 0.8 : 1));
      }
      if (p.hands === 'both' && p.kind !== 'listen') {
        const c = Math.min(this.chance(b, 'L', 'both', p.tempoPct, p.kind === 'notes'), this.chance(b, 'R', 'both', p.tempoPct, p.kind === 'notes'));
        up('both', this.model.gain(c) * (p.kind === 'notes' ? 0.8 : 1));
      }
    }
  }

  /** Expected share of right notes: the whole piece, both hands, at this tempo. */
  test(tempoPct = 100): number {
    const notes = playableNotes(this.song);
    return notes.reduce((a, n) => a + this.chance(n.measure, n.hand, 'both', tempoPct, false), 0) / notes.length;
  }
  /** A night's sleep: some of what was gained is lost. */
  forget(share = 0.15, before?: Map<number, { R: number; L: number; both: number }>) {
    for (const [b, s] of this.skill) for (const k of ['R', 'L', 'both'] as const) {
      const base = before?.get(b)?.[k] ?? 0;
      if (s[k] > base) s[k] -= share * (s[k] - base);
    }
  }
}
