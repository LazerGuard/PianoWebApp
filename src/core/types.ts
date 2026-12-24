// Shared data model. Every module reads and writes these types.
// Changing them affects every package: coordinate before editing.

export type Hand = 'L' | 'R';
export type HandsSetting = 'L' | 'R' | 'both';

export type SongSource = 'catalog' | 'musicxml' | 'midi' | 'photo';

export type Measure = {
  index: number; // 1-based bar number
  startBeats: number; // onset of the bar, in quarter-note beats from song start
  lengthBeats: number;
  timeSig: [number, number];
};

export type ScoreNote = {
  id: string; // stable within a song, e.g. "n42"
  pitch: number; // MIDI 21-108
  onsetBeats: number; // quarter-note beats from song start
  durationBeats: number;
  hand: Hand;
  measure: number; // 1-based bar number
  finger?: number;
  tiedFromPrevious?: boolean; // continuation of a tie: never expected to be struck
};

export type Song = {
  id: string;
  title: string;
  composer?: string;
  source: SongSource;
  level?: number; // 1 (easiest) to 5
  key?: string; // e.g. "C major"
  tags?: string[];
  tagsUpdatedAt?: string; // last time the user changed the tags; apart from updatedAt, so that a sync keeps both kinds of edit
  musicXml?: string; // for notation display
  tempoBpm: number; // quarter notes per minute
  timeSig: [number, number];
  measures: Measure[];
  notes: ScoreNote[]; // sorted by onsetBeats, then pitch
  createdAt?: string;
  updatedAt?: string; // last saved or edited by the user; a sync between devices keeps the newer version
  licence?: string; // catalog provenance note
};

export type PlayedNote = {
  pitch: number;
  velocity: number;
  onMs: number; // performance.now() at note-on, minus latency offset
  offMs?: number;
};

export type PedalEvent = { ms: number; down: boolean };

export type MatchResultKind = 'correct' | 'early' | 'late' | 'wrong' | 'missed' | 'extra';

export type MatchRecord = {
  scoreNoteId?: string;
  playedIndex?: number; // index into Session.played; a later record for the same key replaces an earlier 'wrong' one
  result: MatchResultKind;
  timingMs?: number; // played minus due; negative = early
  pass?: number; // 0-based repeat of the practised range (wait / play-along); absent in follow sessions and older data
};

export type SessionSettings = {
  mode: 'wait' | 'playalong' | 'free';
  hands: HandsSetting;
  tempoPct: number; // 40-100
  loop?: [number, number]; // bar range, inclusive
};

export type SessionJump = { atMs: number; fromMeasure: number; toMeasure: number };

export type Session = {
  id: string;
  songId?: string;
  startedAt: string; // ISO
  endedAt?: string;
  played: PlayedNote[];
  pedal?: PedalEvent[];
  matches: MatchRecord[];
  settings: SessionSettings;
  jumps?: SessionJump[]; // from auto-detect (phase 4)
};

export type PracticeTask = {
  id: string;
  songId: string;
  measures: [number, number];
  hands: HandsSetting;
  tempoPct: number;
  mode: 'wait' | 'playalong';
  reason: string;
  rule: string; // which rule created it, e.g. "low-accuracy"
  target?: string; // what closes it, e.g. "3 clean runs"
  status: 'open' | 'done';
  createdAt: string;
  doneAt?: string;
  priority?: number;
};
