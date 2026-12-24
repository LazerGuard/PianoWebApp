// Plays a song from the library so that it can be recognised. One preview at a time.
import type { Song } from '../../core/types';
import { demoNotes } from '../../lesson/runner';
import { playPiano } from '../lesson/pianoSound';
import { getAudioContext } from '../practice/metronome';

export type Preview = {
  /** Score position (quarter beats) that sounds now. */
  beat(): number;
  stop(): void;
};

/** Notes are handed to the sound engine this far ahead, so a long piece does not weigh on it all at once. */
const AHEAD_MS = 2000;
const LEAD_MS = 120;

let current: (() => void) | undefined;
let request = 0;

/**
 * Play from a bar to the end. `onStop` is called once, when the piece is over, when stop() is called or when another
 * preview starts. Gives 'blocked' when the browser allows no sound yet (it wants a click first), and undefined when
 * another preview was asked for or this one was cancelled meanwhile.
 */
export async function startPreview(song: Song, fromBar: number, onStop: () => void): Promise<Preview | 'blocked' | undefined> {
  current?.();
  const mine = ++request;
  const ctx = getAudioContext();
  if (!ctx) return 'blocked';
  if (ctx.state !== 'running') {
    await Promise.race([ctx.resume().catch(() => undefined), new Promise((r) => setTimeout(r, 1000))]);
    if (mine !== request) return undefined;
    if ((ctx.state as AudioContextState) !== 'running') return 'blocked';
  }
  const from = song.measures.find((m) => m.index === fromBar) ?? song.measures[0];
  const last = song.measures[song.measures.length - 1];
  const startMs = performance.now() + LEAD_MS;
  const { notes, endMs } = demoNotes(song, { bars: [from.index, last.index], hands: 'both', tempoPct: 100 }, startMs);
  notes.sort((a, b) => a.atMs - b.atMs);

  const sounding: { endMs: number; stop: () => void }[] = [];
  let next = 0;
  const pump = () => {
    const now = performance.now();
    if (now > endMs + 300) return stop();
    while (sounding.length && sounding[0].endMs < now) sounding.shift()!.stop();
    const begin = next;
    while (next < notes.length && notes[next].atMs < now + AHEAD_MS) next++;
    if (next === begin) return;
    const part = notes.slice(begin, next);
    sounding.push({ endMs: Math.max(...part.map((n) => n.atMs + n.durationMs)) + 1000, stop: playPiano(part) });
  };
  const timer = setInterval(pump, 500);
  const hidden = () => document.visibilityState === 'hidden' && stop();
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', hidden);
    for (const s of sounding) s.stop();
    if (current === stop) current = undefined;
    onStop();
  };
  document.addEventListener('visibilitychange', hidden);
  current = stop;
  pump();
  return { stop, beat: () => from.startBeats + (Math.max(0, performance.now() - startMs) * song.tempoBpm) / 60000 };
}

/** Drop a preview that is still waiting for the browser to allow sound. */
export function cancelPending() {
  request++;
}
