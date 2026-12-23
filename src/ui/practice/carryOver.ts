// Hands notes from song detection to the practice screen when a recognised song opens by itself:
// the notes that led to the recognition belong to the new song, not to the one that was open before.
import type { PlayedNote } from '../../core/types';

let carried: { songId: string; notes: PlayedNote[] } | undefined;

export function carryNotes(songId: string, notes: PlayedNote[]): void {
  carried = { songId, notes };
}

/** The carried notes of this song, once. */
export function takeCarriedNotes(songId: string): PlayedNote[] {
  if (carried?.songId !== songId) return [];
  const { notes } = carried;
  carried = undefined;
  return notes;
}

/** Notes from this time on belong to another song (undefined: none do). */
export function carriedAwaySince(songId: string): number | undefined {
  return carried && carried.songId !== songId ? carried.notes[0]?.onMs : undefined;
}
