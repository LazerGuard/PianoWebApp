// Fixture songs for detection tests, plus a random song generator for performance budgets.
import { songFromText } from '../../core/music';
import { rng } from '../../core/testing/synth';
import type { Song } from '../../core/types';

// Twinkle bars 1-2 are shared (both hands) with "abc"; twinkle bars 5-6 = 7-8 and 9-12 = 1-4.
const TW_R1 = 'C4 C4 G4 G4 | A4 A4 G4:2 | F4 F4 E4 E4 | D4 D4 C4:2';
const TW_L1 = 'C3+G3:2 E3:2 | F3:2 C3+E3:2 | D3+F3:2 C3:2 | G2+G3:2 C3:2';

export const fixtureSongs: Song[] = [
  songFromText({
    id: 'twinkle', title: 'Twinkle Twinkle', bpm: 100,
    right: `${TW_R1} | G4 G4 F4 F4 | E4 E4 D4:2 | G4 G4 F4 F4 | E4 E4 D4:2 | ${TW_R1}`,
    left: `${TW_L1} | C3:2 D3:2 | C3+E3:2 G2:2 | C3:2 D3:2 | C3+E3:2 G2:2 | ${TW_L1}`,
  }),
  songFromText({
    id: 'abc', title: 'Alphabet Song', bpm: 100,
    right: 'C4 C4 G4 G4 | A4 A4 G4:2 | F4 F4 E4 E4 | D4:0.5 D4:0.5 D4:0.5 D4:0.5 C4:2 | E4 G4 C5:2 | B4 A4 G4:2 | A4:0.5 B4:0.5 C5 G4 E4 | F4 D4 C4:2',
    left: 'C3+G3:2 E3:2 | F3:2 C3+E3:2 | F3+A3:2 C3+G3:2 | G2:2 C3+E3:2 | C3+E3:2 E3+G3:2 | G2+D3:2 E3:2 | F3:2 C3:2 | G2+F3:2 C2+C3:2',
  }),
  songFromText({
    id: 'ode', title: 'Ode to Joy', bpm: 110,
    right: 'B4 B4 C5 D5 | D5 C5 B4 A4 | G4 G4 A4 B4 | B4:1.5 A4:0.5 A4:2 | B4 B4 C5 D5 | D5 C5 B4 A4 | G4 G4 A4 B4 | A4:1.5 G4:0.5 G4:2 | A4 A4 B4 G4 | A4 B4:0.5 C5:0.5 B4 G4 | A4 B4:0.5 C5:0.5 B4 A4 | G4 A4 D4:2',
    left: 'G2 D3 B2 D3 | F#2 D3 A2 D3 | E2 B2 G2 B2 | D2 A2 F#2 A2 | G2 D3 B2 D3 | F#2 D3 A2 D3 | E2 B2 G2 B2 | D3 D2 G2:2 | D3+F#3:2 G2+B2:2 | D3+F#3:2 E3+G3:2 | D3+F#3:2 G2+D3:2 | B2 C3 D3:2',
  }),
  songFromText({
    id: 'mary', title: 'Mary Had a Little Lamb', bpm: 100,
    right: 'E4 D4 C4 D4 | E4 E4 E4:2 | D4 D4 D4:2 | E4 G4 G4:2 | E4 D4 C4 D4 | E4 E4 E4 E4 | D4 D4 E4 D4 | C4:4',
    left: 'C3 G3 E3 G3 | C3 G3 E3 G3 | B2 G3 F3 G3 | C3 G3 E3 G3 | A2 E3 C3 E3 | C3 G3 E3 G3 | G2 F3 D3 F3 | C3+E3+G3:4',
  }),
  songFromText({
    id: 'frere', title: 'Frère Jacques', bpm: 104,
    right: 'F4 G4 A4 F4 | F4 G4 A4 F4 | A4 Bb4 C5:2 | A4 Bb4 C5:2 | C5:0.5 D5:0.5 C5:0.5 Bb4:0.5 A4 F4 | C5:0.5 D5:0.5 C5:0.5 Bb4:0.5 A4 F4 | F4 C4 F4:2 | F4 C4 F4:2',
    left: 'F2:2 C3:2 | F2:2 A2:2 | F3+A3:2 E3+C4:2 | D3+A3:2 C3+A3:2 | F2 A2 C3 A2 | Bb2 D3 C3 A2 | F3 C3 F2:2 | C3+E3:2 F2+F3:2',
  }),
  songFromText({
    id: 'jingle', title: 'Jingle Bells', bpm: 116,
    right: 'E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:0.5 | E4:4 | F4 F4 F4:1.5 F4:0.5 | F4 E4 E4 E4:0.5 E4:0.5 | E4 D4 D4 E4 | D4:2 G4:2',
    left: 'C3 G2 C3 G2 | A2 E3 A2 E3 | F2 C3 G2 D3 | C3+E3+G3:4 | F2 A2 C3 A2 | C3 G3 C3 G3 | G2 D3 G2 D3 | G2+B2+D3:2 G2:2',
  }),
  songFromText({
    id: 'auclair', title: 'Au clair de la lune', bpm: 92,
    right: 'C5 C5 C5 D5 | E5:2 D5:2 | C5 E5 D5 D5 | C5:4 | D5 D5 D5 D5 | A4:2 A4:2 | D5 C5 B4 A4 | G4:4',
    left: 'C4+E4:2 G3:2 | C4:2 B3+G3:2 | A3:2 F3+G3:2 | C3+G3+C4:4 | F3+A3:2 D3:2 | F3:2 C3:2 | B2+G3:2 D3+F#3:2 | G2+D3+G3:4',
  }),
  songFromText({
    id: 'saints', title: 'When the Saints', bpm: 120,
    right: 'r C4 E4 F4 | G4:4 | r C4 E4 F4 | G4:4 | r C4 E4 F4 | G4:2 E4:2 | C4:2 E4:2 | D4:4',
    left: 'C2:4 | C3+E3+G3:4 | E2:4 | E3+G3+C4:2 C3:2 | A2:4 | E3:2 C3:2 | A2+E3:2 F2+C3:2 | G2+B2+F3:4',
  }),
  songFromText({
    id: 'london', title: 'London Bridge', bpm: 108,
    right: 'G4:1.5 A4:0.5 G4 F4 | E4 F4 G4:2 | D4 E4 F4:2 | E4 F4 G4:2 | G4:1.5 A4:0.5 G4 F4 | E4 F4 G4:2 | D4:2 G4:2 | E4 C4:3',
    left: 'C3+E3:2 B2+D3:2 | C3 E3 G3:2 | G2+B2:2 G2+D3:2 | C3 G2 C3:2 | E3+G3:2 D3+F3:2 | C3+E3 G2 C3:2 | B2:2 G2:2 | C3 G2 C2:2',
  }),
  songFromText({
    id: 'lightly', title: 'Lightly Row', bpm: 112,
    right: 'D5 B4 B4:2 | C5 A4 A4:2 | G4 A4 B4 C5 | D5 D5 D5:2 | D5 B4 B4:2 | C5 A4 A4:2 | G4 B4 D5 D5 | G4:4',
    left: 'G2 D3 G3 D3 | D2 A2 F#3 A2 | G2:2 E3:2 | D3 C3 B2 A2 | G2+G3:4 | F#2+D3:4 | E2 G2 D2 F#2 | G2+B2+D3:4',
  }),
  songFromText({
    id: 'minuet', title: 'Minuet in G', bpm: 120, timeSig: [3, 4],
    right: 'D5 G4:0.5 A4:0.5 B4:0.5 C5:0.5 | D5 G4 G4 | E5 C5:0.5 D5:0.5 E5:0.5 F#5:0.5 | G5 G4 G4 | C5 D5:0.5 C5:0.5 B4:0.5 A4:0.5 | B4 C5:0.5 B4:0.5 A4:0.5 G4:0.5 | F#4 G4:0.5 A4:0.5 B4:0.5 G4:0.5 | A4:3',
    left: 'G3+B3+D4:2 A3 | B3:3 | C4:3 | B3:3 | A3:3 | G3:3 | D4 B3 G3 | D4 D3 C4',
  }),
];

/** Random diatonic-ish songs with melody + accompaniment, for performance budgets. */
export function randomSongs(count: number, notesPerSong = 500, seed = 11): Song[] {
  const r = rng(seed);
  const scale = [0, 2, 4, 5, 7, 9, 11];
  const songs: Song[] = [];
  for (let s = 0; s < count; s++) {
    const key = Math.floor(r.next() * 12) - 6;
    const right: string[] = [];
    const left: string[] = [];
    let deg = 7 + Math.floor(r.next() * 5);
    let notes = 0, beatsR = 0, beatsL = 0;
    const name = (p: number) => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][((p % 12) + 12) % 12] + (Math.floor(p / 12) - 1);
    const pitchOf = (d: number, base: number) => base + key + Math.floor(d / 7) * 12 + scale[((d % 7) + 7) % 7];
    while (notes < notesPerSong) {
      deg = Math.max(0, Math.min(14, deg + Math.round(r.gauss() * 1.6)));
      const dur = [0.5, 1, 1, 1, 2][Math.floor(r.next() * 5)];
      const p = pitchOf(deg, 60);
      const chord = r.next() < 0.15 ? `${name(p - 4 < 55 ? p : p - 4)}+${name(p)}` : name(p);
      right.push(`${chord}:${dur}`);
      notes += chord.includes('+') ? 2 : 1;
      beatsR += dur;
      while (beatsL < beatsR) {
        const root = Math.floor(r.next() * 7);
        const bp = pitchOf(root, 48);
        const triad = r.next() < 0.5;
        left.push(triad ? `${name(bp)}+${name(pitchOf(root + 2, 48))}+${name(pitchOf(root + 4, 48))}:2` : `${name(bp)}:2`);
        beatsL += 2;
        notes += triad ? 3 : 1;
      }
    }
    songs.push(songFromText({ id: `rnd${s}`, title: `Random ${s}`, bpm: 90 + Math.floor(r.next() * 40), right: right.join(' '), left: left.join(' ') }));
  }
  return songs;
}
