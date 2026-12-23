// Pure helpers for Wait / Play-along runs that are started and ended from the piano.
import { groupChords, playableNotes } from '../../core/music';
import type { HandsSetting, MatchRecord, PlayedNote, Song } from '../../core/types';
import type { PassSummary } from '../../matcher/matcher';

/** The notes of the opening chord must be played within this time to start a run. */
export const OPENING_WINDOW_MS = 1000;
/** Wait mode ends (and is saved) after this much silence. */
export const WAIT_IDLE_MS = 20000;
/** Play-along ends after one silent repeat of the loop, but not before / not later than this. */
export const PLAYALONG_IDLE_MIN_MS = 8000;
export const PLAYALONG_IDLE_MAX_MS = 20000;
/** Speed up: tempo steps after a clean repeat. */
export const TEMPO_STEP = 5;

/** Pitches of the first chord of the practised range. */
export function openingPitches(song: Song, hands: HandsSetting, loop?: [number, number]): number[] {
  const notes = playableNotes(song, hands).filter((n) => !loop || (n.measure >= loop[0] && n.measure <= loop[1]));
  return [...new Set((groupChords(notes)[0] ?? []).map((n) => n.pitch))];
}

/**
 * Watches idle playing for the opening chord. Returns the notes that form it once it is complete.
 * Any other note starts over, so warming up or noodling does not start a run.
 */
export function createOpeningDetector(pitches: readonly number[]) {
  let got: PlayedNote[] = [];
  return (n: PlayedNote): PlayedNote[] | undefined => {
    if (!pitches.includes(n.pitch)) {
      got = [];
      return undefined;
    }
    got = [...got.filter((g) => g.pitch !== n.pitch && n.onMs - g.onMs <= OPENING_WINDOW_MS), n];
    if (got.length < pitches.length) return undefined;
    const out = got;
    got = [];
    return out;
  };
}

/**
 * What to save of a run: repeats without a single played note are dropped, and so are the misses after the
 * last played note when the player had stopped (`abandoned`) or the repeat was cut short by Stop.
 */
export function trimRun(records: MatchRecord[], passes: Pick<PassSummary, 'pass' | 'complete'>[], abandoned: boolean): MatchRecord[] {
  const played = new Set(records.filter((r) => r.playedIndex !== undefined).map((r) => r.pass ?? 0));
  const kept = records.filter((r) => played.has(r.pass ?? 0));
  const last = kept.reduce((a, r, i) => (r.playedIndex !== undefined ? i : a), -1);
  const cut = abandoned || !passes.find((p) => p.pass === (kept[last]?.pass ?? 0))?.complete;
  return cut ? kept.filter((r, i) => i <= last || r.result !== 'missed') : kept;
}

/** Beats per bar, click length and count-in of a bar; a pickup bar gets a full bar plus the beats before it. */
export function countInOf(bar: { lengthBeats: number; timeSig: [number, number] } | undefined, bpm: number) {
  const [beatsPerBar, unit] = bar?.timeSig ?? [4, 4];
  const clickMs = (60000 / bpm) * (4 / unit);
  const barClicks = Math.round((bar?.lengthBeats ?? 4) / (4 / unit));
  const missing = barClicks > 0 && barClicks < beatsPerBar ? beatsPerBar - barClicks : 0;
  return { beatsPerBar, clickMs, clicks: beatsPerBar + missing };
}
