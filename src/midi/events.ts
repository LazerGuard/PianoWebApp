// Input event stream shared by Web MIDI and the computer-keyboard fallback.
import type { PlayedNote } from '../core/types';

export type InputSource = 'midi' | 'keyboard' | 'remote'; // remote: a piano on a linked computer (src/link)

export type NoteOnEvent = {
  type: 'noteon';
  note: PlayedNote; // onMs already corrected by settings.latencyMs
  rawMs: number; // uncorrected timestamp (performance.now() timebase)
  source: InputSource;
};
export type NoteOffEvent = { type: 'noteoff'; pitch: number; ms: number; rawMs: number; source: InputSource };
export type PedalInputEvent = { type: 'pedal'; down: boolean; value: number; ms: number; rawMs: number; source: InputSource };

export type InputEvent = NoteOnEvent | NoteOffEvent | PedalInputEvent;
export type InputListener = (e: InputEvent) => void;

/** Minimal synchronous pub/sub. */
export class InputBus {
  private listeners = new Set<InputListener>();
  subscribe(fn: InputListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  emit(e: InputEvent): void {
    for (const fn of [...this.listeners]) {
      try {
        fn(e);
      } catch (err) {
        console.error('input listener failed', err);
      }
    }
  }
  get size(): number {
    return this.listeners.size;
  }
}

/**
 * Decode one raw MIDI message. Note-on with velocity 0 is a note-off. CC64 >= 64 is sustain down.
 * Returns null for anything else (clock, active sensing, other CCs...).
 */
export function parseMidiMessage(
  data: ArrayLike<number>,
  rawMs: number,
  latencyMs = 0,
  source: InputSource = 'midi',
): InputEvent | null {
  if (!data || data.length < 2) return null;
  const status = data[0] & 0xf0;
  const d1 = data[1] & 0x7f;
  const d2 = (data[2] ?? 0) & 0x7f;
  const ms = rawMs - latencyMs;
  if (status === 0x90 && d2 > 0) return { type: 'noteon', note: { pitch: d1, velocity: d2, onMs: ms }, rawMs, source };
  if (status === 0x80 || (status === 0x90 && d2 === 0)) return { type: 'noteoff', pitch: d1, ms, rawMs, source };
  if (status === 0xb0 && d1 === 64) return { type: 'pedal', down: d2 >= 64, value: d2, ms, rawMs, source };
  return null;
}
