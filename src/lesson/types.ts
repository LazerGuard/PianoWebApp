// Lesson coach: shared types. The engine decides, the screen performs; neither needs a click between steps.
import type { HandsSetting } from '../core/types';

/** listen: the coach plays. notes: right notes at the player's own pace (wait mode). tempo: with the metronome (play-along). */
export type StepKind = 'listen' | 'notes' | 'tempo';
/** Why the step is there: shapes what the coach says and what happens after it. */
export type StepPurpose = 'try' | 'learn' | 'spot' | 'join' | 'review' | 'whole';

export type LessonStep = {
  /** Counts up; a repeat of the same exercise is a new step. */
  id: number;
  kind: StepKind;
  purpose: StepPurpose;
  bars: [number, number];
  hands: HandsSetting;
  tempoPct: number; // for listen: how fast the coach plays
  /** Times in a row without stopping: a short spot is over before it has begun, so it is looped. */
  reps: number;
  say: Phrase[];
};

/** One spoken sentence. `id` names a recorded line; numbers are recorded separately. */
export type Phrase = { id: PhraseId; bars?: [number, number]; };

export type PhraseId =
  | 'welcome' | 'welcome-back' | 'keys'
  | 'right-notes' | 'left-notes' | 'both-notes' | 'right-tempo' | 'left-tempo' | 'both-tempo'
  | 'bars' | 'twice' | 'and-again' | 'press-key' | 'waiting-count'
  | 'good' | 'great' | 'faster' | 'again' | 'almost' | 'slower' | 'own-pace'
  | 'shaky' | 'shaky-right' | 'shaky-left' | 'smaller' | 'one-hand' | 'listen' | 'your-turn'
  | 'back-together' | 'back-to-section' | 'later'
  | 'next-part' | 'join' | 'review' | 'whole' | 'whole-again' | 'know-it' | 'finished'
  | 'both-already' | 'waiting' | 'break' | 'skip' | 'stopped';

export type Grade = 'clean' | 'ok' | 'shaky' | 'lost';

export type BarScore = { bar: number; expected: number; errors: number; errorsL: number; errorsR: number };

export type Outcome = {
  grade: Grade;
  /** Share of expected notes played right (notes steps: right at the first try), 0..1; extra notes count against it. */
  notes: number;
  /** Tempo steps: share of the right notes that were in time, allowing for a constant offset. */
  timing?: number;
  /** Notes steps: the player's own pace, in percent of the song's tempo. */
  pacePct?: number;
  bars: BarScore[];
  /** One hand was asked for, but the player played (nearly) all of the other hand too. */
  bothHands?: boolean;
  /** The player gave up in this bar; later bars are not in `bars`. */
  stoppedAt?: number;
};

export type SectionState = {
  bars: [number, number];
  /** Learned hands together up to SECTION_TEMPO (or moved on from, when `weak`). */
  learned: boolean;
  weak?: boolean;
  /** Exercises (all kinds) since this section was last played; for picking a review. */
  lastStep: number;
};

/** What is kept between lessons. */
export type LessonSave = {
  songId: string;
  version: 1;
  /** Changes when the song was edited: old progress no longer fits. */
  fingerprint: string;
  sections: SectionState[];
  /** Highest tempo at which the whole piece went well. */
  wholeTempo: number;
  finished: boolean;
  updatedAt: string;
};

/** Requests made with the coach key or the buttons. */
export type LessonCommand = 'show' | 'easier' | 'skip';
