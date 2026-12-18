// Pairs OSMD graphical notes with Song ScoreNotes.
import type { GraphicalNote, OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import type { ScoreNote } from '../../core/types';

export type OsmdMap = {
  steps: number[]; // onset (quarter beats) of each cursor step, in iteration order
  byNote: Map<string, GraphicalNote[]>;
};

const keyOf = (beat: number, pitch: number) => `${Math.round(beat * 48)}:${pitch}`;

/**
 * Walk OSMD's cursor through the score in time order and pair each graphical note with a ScoreNote
 * by (onset in quarter beats, MIDI pitch). Each ScoreNote is used once (two hands on one pitch both map).
 */
export function buildOsmdNoteMap(osmd: OpenSheetMusicDisplay, notes: ScoreNote[]): OsmdMap {
  const queue = new Map<string, ScoreNote[]>();
  for (const n of notes) {
    const k = keyOf(n.onsetBeats, n.pitch);
    const list = queue.get(k);
    if (list) list.push(n);
    else queue.set(k, [n]);
  }
  const steps: number[] = [];
  const byNote = new Map<string, GraphicalNote[]>();
  const cursor = osmd.cursor;
  if (!cursor) return { steps, byNote };
  cursor.reset();
  let guard = 0;
  while (!cursor.iterator.EndReached && guard++ < 100000) {
    const beat = cursor.iterator.currentTimeStamp.RealValue * 4; // whole notes -> quarter beats
    steps.push(beat);
    for (const g of cursor.GNotesUnderCursor()) {
      const src = g.sourceNote;
      if (!src || src.isRest() || !src.Pitch) continue;
      const pitch = src.halfTone + 12; // OSMD halfTone: C4 = 48
      const k = keyOf(beat, pitch);
      const n = queue.get(k)?.shift();
      if (!n) continue; // repeat pass already mapped, or note not in the Song
      const list = byNote.get(n.id);
      if (list) list.push(g);
      else byNote.set(n.id, [g]);
    }
    cursor.next();
  }
  cursor.reset();
  return { steps, byNote };
}

