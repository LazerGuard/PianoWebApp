// Standard MIDI file -> Song.
import { Midi } from '@tonejs/midi';
import { keyName, songToMusicXml } from '../core/musicxml';
import type { Hand, Measure, ScoreNote, Song } from '../core/types';

/** Quantize to the nearest 16th, or to the nearest triplet 8th when that is clearly closer. */
export function quantizeBeats(x: number): number {
  const q16 = Math.round(x * 4) / 4;
  const qT = Math.round(x * 3) / 3;
  return Math.abs(x - qT) < Math.abs(x - q16) / 2 ? qT : q16;
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];

/** Guess a major key signature (in fifths, -6..6) from pitch classes, preferring fewer accidentals. */
export function guessFifths(pitches: number[]): number {
  if (!pitches.length) return 0;
  const hist = new Array(12).fill(0);
  for (const p of pitches) hist[p % 12]++;
  let best = 0;
  let bestScore = -Infinity;
  for (let f = -6; f <= 6; f++) {
    const tonic = (((f * 7) % 12) + 12) % 12;
    const inScale = MAJOR_SCALE.reduce((a, s) => a + hist[(tonic + s) % 12], 0);
    const score = inScale - Math.abs(f) * 0.01 * pitches.length;
    if (score > bestScore) { bestScore = score; best = f; }
  }
  return best;
}

const MIDI_KEYS: Record<string, number> = {
  Cb: -7, Gb: -6, Db: -5, Ab: -4, Eb: -3, Bb: -2, F: -1, C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7,
};

type RawNote = { pitch: number; on: number; dur: number; hand: Hand };

export function importMidiFile(data: ArrayBuffer, name: string): Song {
  let midi: Midi;
  try {
    midi = new Midi(data);
  } catch {
    throw new Error(`"${name}" is not a valid MIDI file.`);
  }
  const ppq = midi.header.ppq || 480;
  const tracks = midi.tracks.filter((t) => t.notes.length && !t.instrument.percussion && t.channel !== 9);
  if (!tracks.length) throw new Error(`"${name}" contains no playable notes.`);

  const raw: RawNote[] = [];
  const push = (n: { midi: number; ticks: number; durationTicks: number }, hand: Hand) => {
    const on = Math.max(0, quantizeBeats(n.ticks / ppq));
    const dur = Math.max(0.25, quantizeBeats(n.durationTicks / ppq));
    raw.push({ pitch: n.midi, on, dur, hand });
  };

  if (tracks.length === 1) {
    for (const n of tracks[0].notes) push(n, n.midi >= 60 ? 'R' : 'L');
  } else {
    const avg = tracks.map((t) => t.notes.reduce((a, n) => a + n.midi, 0) / t.notes.length);
    const hi = avg.indexOf(Math.max(...avg));
    const lo = avg.indexOf(Math.min(...avg));
    tracks.forEach((t, i) => {
      const hand: Hand = i === hi ? 'R' : i === lo ? 'L' : Math.abs(avg[i] - avg[hi]) <= Math.abs(avg[i] - avg[lo]) ? 'R' : 'L';
      for (const n of t.notes) push(n, hand);
    });
  }

  // Deduplicate and remove same-pitch overlaps within a hand (cut the earlier note short).
  raw.sort((a, b) => a.on - b.on || a.pitch - b.pitch);
  const kept: RawNote[] = [];
  const last = new Map<string, RawNote>();
  for (const n of raw) {
    const k = n.hand + n.pitch;
    const prev = last.get(k);
    if (prev && Math.abs(prev.on - n.on) < 1e-6) { prev.dur = Math.max(prev.dur, n.dur); continue; }
    if (prev && prev.on + prev.dur > n.on + 1e-6) prev.dur = round6(n.on - prev.on);
    kept.push(n);
    last.set(k, n);
  }

  // Time signatures and measures.
  const sigs = midi.header.timeSignatures
    .map((t) => ({ beat: quantizeBeats(t.ticks / ppq), sig: [t.timeSignature[0], t.timeSignature[1]] as [number, number] }))
    .filter((s) => s.sig[0] > 0 && s.sig[1] > 0)
    .sort((a, b) => a.beat - b.beat);
  if (!sigs.length || sigs[0].beat > 0) sigs.unshift({ beat: 0, sig: sigs[0]?.beat === 0 ? sigs[0].sig : [4, 4] });
  const end = Math.max(...kept.map((n) => n.on + n.dur), 1);
  const measures: Measure[] = [];
  let t = 0;
  let si = 0;
  while (t < end - 1e-6) {
    while (si + 1 < sigs.length && sigs[si + 1].beat <= t + 1e-6) si++;
    const sig = sigs[si].sig;
    let len = (sig[0] * 4) / sig[1];
    // A time-signature change in the middle of a bar shortens that bar.
    const next = sigs[si + 1];
    if (next && next.beat < t + len - 1e-6) len = next.beat - t;
    measures.push({ index: measures.length + 1, startBeats: round6(t), lengthBeats: round6(len), timeSig: sig });
    t += len;
  }
  const measureAt = (beat: number) => {
    let idx = 1;
    for (const m of measures) if (m.startBeats <= beat + 1e-6) idx = m.index;
    return idx;
  };

  const notes: ScoreNote[] = kept
    .filter((n) => n.dur > 0)
    .map((n, i) => ({ id: `n${i}`, pitch: n.pitch, onsetBeats: round6(n.on), durationBeats: round6(n.dur), hand: n.hand, measure: measureAt(n.on) }));

  const ks = midi.header.keySignatures[0];
  let key: string;
  if (ks && ks.key in MIDI_KEYS) {
    // @tonejs/midi names the signature by its major key; `scale` gives the mode.
    key = keyName(MIDI_KEYS[ks.key], ks.scale === 'minor' ? 'minor' : 'major');
  } else {
    key = keyName(guessFifths(notes.map((n) => n.pitch)));
  }

  const title = midi.header.name?.trim() || name.replace(/\.(midi?|MIDI?)$/, '').replace(/[_-]+/g, ' ').trim() || 'Untitled';
  const song: Song = {
    id: 'midi-' + (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)),
    title,
    source: 'midi',
    key,
    tempoBpm: Math.round(midi.header.tempos[0]?.bpm ?? 120),
    timeSig: measures[0]?.timeSig ?? [4, 4],
    measures,
    notes,
    createdAt: new Date().toISOString(),
  };
  song.musicXml = songToMusicXml(song);
  return song;
}
