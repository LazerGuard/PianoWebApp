import type { Hand, ScoreNote, Song } from './types';

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function pitchName(pitch: number): string {
  return `${NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
}

/** "C4" -> 60, "F#3" -> 54, "Bb2" -> 46 */
export function parsePitch(name: string): number {
  const m = /^([A-Ga-g])([#b]*)(-?\d)$/.exec(name.trim());
  if (!m) throw new Error(`Bad pitch name: ${name}`);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1].toUpperCase() as 'C'];
  let alter = 0;
  for (const ch of m[2]) alter += ch === '#' ? 1 : -1;
  return (Number(m[3]) + 1) * 12 + base + alter;
}

export const beatsToMs = (beats: number, bpm: number) => (beats * 60000) / bpm;
export const msToBeats = (ms: number, bpm: number) => (ms * bpm) / 60000;

/** Notes the player is expected to strike (drops tie continuations), optionally one hand only. */
export function playableNotes(song: Song, hands: 'L' | 'R' | 'both' = 'both'): ScoreNote[] {
  return song.notes.filter((n) => !n.tiedFromPrevious && (hands === 'both' || n.hand === hands));
}

/** Group notes whose onsets are within `toleranceBeats` into chords, in time order. */
export function groupChords(notes: ScoreNote[], toleranceBeats = 0.05): ScoreNote[][] {
  const sorted = [...notes].sort((a, b) => a.onsetBeats - b.onsetBeats || a.pitch - b.pitch);
  const out: ScoreNote[][] = [];
  for (const n of sorted) {
    const last = out[out.length - 1];
    if (last && n.onsetBeats - last[0].onsetBeats <= toleranceBeats) last.push(n);
    else out.push([n]);
  }
  return out;
}

export function measureAtBeat(song: Song, beat: number): number {
  let idx = 1;
  for (const m of song.measures) if (m.startBeats <= beat + 1e-6) idx = m.index;
  return idx;
}

/**
 * Build a Song from a compact text notation, for tests and fixtures.
 * Each hand is a space-separated list of tokens: PITCH:BEATS, chords with "+", rests "r:BEATS", bar lines "|" (ignored).
 * Example right hand: "E4:1 E4:1 F4:1 G4:1 | C4+E4+G4:2 r:2"
 */
export function songFromText(opts: {
  id?: string; title?: string; bpm?: number; timeSig?: [number, number];
  right?: string; left?: string;
}): Song {
  const timeSig = opts.timeSig ?? [4, 4];
  const barBeats = (timeSig[0] * 4) / timeSig[1];
  const notes: Omit<ScoreNote, 'id' | 'measure'>[] = [];
  let maxBeat = 0;
  const parseHand = (text: string | undefined, hand: Hand) => {
    if (!text) return;
    let t = 0;
    for (const tok of text.split(/\s+/).filter((s) => s && s !== '|')) {
      const [p, d] = tok.split(':');
      const dur = Number(d ?? 1);
      if (p !== 'r') for (const name of p.split('+')) notes.push({ pitch: parsePitch(name), onsetBeats: t, durationBeats: dur, hand });
      t += dur;
    }
    maxBeat = Math.max(maxBeat, t);
  };
  parseHand(opts.right, 'R');
  parseHand(opts.left, 'L');
  notes.sort((a, b) => a.onsetBeats - b.onsetBeats || a.pitch - b.pitch);
  const nBars = Math.max(1, Math.ceil(maxBeat / barBeats - 1e-9));
  const measures = Array.from({ length: nBars }, (_, i) => ({ index: i + 1, startBeats: i * barBeats, lengthBeats: barBeats, timeSig }));
  return {
    id: opts.id ?? 'test-song',
    title: opts.title ?? 'Test song',
    source: 'catalog',
    tempoBpm: opts.bpm ?? 100,
    timeSig,
    measures,
    notes: notes.map((n, i) => ({ ...n, id: `n${i}`, measure: Math.floor(n.onsetBeats / barBeats + 1e-9) + 1 })),
  };
}
