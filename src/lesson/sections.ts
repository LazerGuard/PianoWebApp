// Splits a song into parts small enough to learn in one go.
import { playableNotes } from '../core/music';
import type { Hand, HandsSetting, Song } from '../core/types';

export const MAX_SECTION_BARS = 4;
/** More notes than this in four bars: use shorter parts. */
export const DENSE_NOTES = 56;

export function splitSections(song: Song): [number, number][] {
  const counts = new Map<number, number>();
  for (const n of playableNotes(song)) counts.set(n.measure, (counts.get(n.measure) ?? 0) + 1);
  const bars = song.measures.map((m) => m.index).filter((i) => i > 0 || counts.has(i));
  while (bars.length && !counts.has(bars[bars.length - 1])) bars.pop();
  while (bars.length && !counts.has(bars[0])) bars.shift();
  if (!bars.length) return [];
  const out: [number, number][] = [];
  const first = song.measures.find((m) => m.index === bars[0])!;
  // a pickup bar belongs to the phrase after it
  const pickup = bars.length > 1 && first.lengthBeats < (first.timeSig[0] * 4) / first.timeSig[1] - 1e-6 ? 1 : 0;
  let i = 0;
  while (i < bars.length) {
    const extra = i === 0 ? pickup : 0;
    let len = MAX_SECTION_BARS + extra;
    const notes = (n: number) => bars.slice(i, i + n).reduce((a, b) => a + (counts.get(b) ?? 0), 0);
    if (notes(len) > DENSE_NOTES) len = 2 + extra;
    // no single bar left over at the end
    if (bars.length - (i + len) === 1) len = len > 2 + extra ? len - 1 : len + 1;
    const end = Math.min(bars.length, i + len) - 1;
    if (notes(end - i + 1) > 0) out.push([bars[i], bars[end]]);
    i = end + 1;
  }
  return out;
}

export const inBars = (measure: number, [a, b]: [number, number]) => measure >= a && measure <= b;

export function handsIn(song: Song, bars: [number, number]): Hand[] {
  const notes = playableNotes(song).filter((n) => inBars(n.measure, bars));
  return (['R', 'L'] as const).filter((h) => notes.some((n) => n.hand === h));
}

/** The setting to practise these bars with "both" hands: one hand if the other has nothing to play. */
export function togetherIn(song: Song, bars: [number, number]): HandsSetting {
  const hs = handsIn(song, bars);
  return hs.length === 1 ? hs[0] : 'both';
}

/** Two parts with the same fingerprint have the same notes, so only one of them has to be learned. */
export function barsFingerprint(song: Song, bars: [number, number]): string {
  const start = song.measures.find((m) => m.index === bars[0])?.startBeats ?? 0;
  return playableNotes(song)
    .filter((n) => inBars(n.measure, bars))
    .map((n) => `${Math.round((n.onsetBeats - start) * 48)}.${n.pitch}.${n.hand}`)
    .sort()
    .join(' ');
}

export function songFingerprint(song: Song): string {
  let h = 5381;
  for (const n of playableNotes(song)) for (const x of [Math.round(n.onsetBeats * 48), n.pitch, n.hand === 'L' ? 1 : 2]) h = ((h * 33) ^ x) >>> 0;
  return `${song.notes.length}-${h.toString(36)}`;
}
