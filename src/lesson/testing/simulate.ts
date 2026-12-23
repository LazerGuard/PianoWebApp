// Runs simulated lessons: the coach against simpler ways to practise, with the same learner and the same time.
import type { Song } from '../../core/types';
import { createLesson } from '../engine';
import { splitSections } from '../sections';
import type { LessonStep, Outcome } from '../types';
import { Learner, type LearnerProfile, type LearningModel, type Practice } from './learner';

export type Policy = { name: string; first(): Practice; next(o: Outcome | undefined): Practice; done?(): boolean };

export const coach = (song: Song): Policy => {
  const e = createLesson(song);
  return { name: 'coach', first: () => e.step, next: (o) => e.next(o), done: () => e.finished };
};
/** Start to end with both hands, over and over; faster when it went well, slower when not. */
export const wholePiece = (song: Song): Policy => {
  const s = splitSections(song);
  let t = 60;
  const p = (): Practice => ({ kind: 'tempo', bars: [s[0][0], s[s.length - 1][1]], hands: 'both', tempoPct: t });
  return { name: 'whole piece', first: p, next: (o) => {
    if (o && (o.grade === 'clean' || o.grade === 'ok')) t = Math.min(100, t + 10);
    else if (o) t = Math.max(40, t - 10);
    return p();
  } };
};
/** The usual advice as a fixed plan: each part right, left, both, three times each, whatever happens. */
export const fixedPlan = (song: Song): Policy => {
  const plan: Practice[] = [];
  const ss = splitSections(song);
  for (const bars of ss) for (const hands of ['R', 'L', 'both'] as const) for (const k of [0, 1, 2]) plan.push({ kind: k ? 'tempo' : 'notes', bars, hands, tempoPct: k === 1 ? 60 : 80 });
  const whole: Practice = { kind: 'tempo', bars: [ss[0][0], ss[ss.length - 1][1]], hands: 'both', tempoPct: 90 };
  let i = 0;
  return { name: 'fixed plan', first: () => plan[0], next: () => plan[++i] ?? whole };
};
/** Four bars with both hands until they are clean at 80 %, then the next four; the whole piece at the end. */
export const loopUntilClean = (song: Song): Policy => {
  const ss = splitSections(song);
  let i = 0;
  let t = 60;
  const p = (): Practice => ({ kind: 'tempo', bars: ss[i] ?? [ss[0][0], ss[ss.length - 1][1]], hands: 'both', tempoPct: i < ss.length ? t : 90 });
  return { name: 'loop until clean', first: p, next: (o) => {
    if (o?.grade === 'clean') {
      if (t >= 80) {
        i++;
        t = 60;
      } else t += 10;
    }
    return p();
  } };
};

export type LessonResult = {
  attempts: number;
  /** Share of right notes over the whole piece, both hands, full tempo: before, after, and the next day. */
  before: number;
  after: number;
  nextDay: number;
  /** Mean share of right notes while practising. */
  success: number;
  /** Attempts that went to pieces (grade lost). */
  lost: number;
  /** Longest run of failed attempts in a row. */
  longestFail: number;
  /** Longest run of the very same exercise. */
  longestSame: number;
  /** Minutes until the learner would play 90 % of the notes of the whole piece right at full tempo. */
  minutesTo90?: number;
  steps: { step: Practice; outcome?: Outcome }[];
};

/** Count-in and getting ready before each exercise; the coach's sentences come on top (the simpler methods do not talk). */
const READY_MS = 3500;
const PHRASE_MS = 1300;

export function runLesson(song: Song, profile: LearnerProfile, model: LearningModel, make: (s: Song) => Policy, seed: number, minutes = 30, fallsOutAt?: number): LessonResult {
  const learner = new Learner(song, profile, model, seed, fallsOutAt);
  const start = new Map([...learner.skill].map(([b, s]) => [b, { ...s }]));
  const policy = make(song);
  const before = learner.test();
  const steps: LessonResult['steps'] = [];
  let t = 0;
  let success = 0;
  let played = 0;
  let lost = 0;
  let fail = 0;
  let longestFail = 0;
  let same = 0;
  let longestSame = 0;
  let prev = '';
  let minutesTo90: number | undefined;
  let p = policy.first();
  while (t < minutes * 60000 && steps.length < 2000) {
    const key = `${p.kind}${p.bars}${p.hands}${p.tempoPct}`;
    t += READY_MS + PHRASE_MS * ('say' in p ? (p as LessonStep).say.length : 0);
    let outcome: Outcome | undefined;
    if (p.kind === 'listen') {
      const beats = song.measures.filter((m) => m.index >= p.bars[0] && m.index <= p.bars[1]).reduce((a, m) => a + m.lengthBeats, 0);
      t += (beats * 60000) / ((song.tempoBpm * p.tempoPct) / 100);
    } else {
      const a = learner.attempt(p);
      outcome = a.outcome;
      t += a.ms;
      played++;
      success += outcome.notes;
      if (outcome.grade === 'lost') lost++;
      fail = outcome.grade === 'lost' || outcome.grade === 'shaky' ? fail + 1 : 0;
      longestFail = Math.max(longestFail, fail);
      same = key === prev ? same + 1 : 1;
      prev = key;
      longestSame = Math.max(longestSame, same);
    }
    learner.learn(p, outcome);
    steps.push({ step: { ...p }, outcome });
    if (minutesTo90 === undefined && learner.test() >= 0.9) minutesTo90 = t / 60000;
    p = policy.next(outcome);
  }
  const after = learner.test();
  learner.forget(0.15, start);
  return { attempts: played, before, after, nextDay: learner.test(), success: success / Math.max(1, played), lost: lost / Math.max(1, played), longestFail, longestSame, minutesTo90, steps };
}

export const describeStep = (s: Practice | LessonStep) => `${'purpose' in s ? `${s.purpose} ` : ''}${s.kind} ${s.bars.join('-')} ${s.hands} ${s.tempoPct}%`;
