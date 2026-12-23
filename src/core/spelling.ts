// Names of keys the way a song writes them.
import { keyFifths } from './musicxml';
import type { Hand, Song } from './types';

const LETTERS = [0, 2, 4, 5, 7, 9, 11];
const NAMES = 'CDEFGAB';

/** Steps of the scale from the lowest C, for a pitch without accidental. */
export const stepOf = (natural: number) => Math.floor(natural / 12) * 7 + LETTERS.indexOf(((natural % 12) + 12) % 12);

/** How to write a key: its step of the scale and its name. Black keys: flat in flat keys, or when next to the note that was meant. */
export function spell(pitch: number, flats: boolean, near?: number): { step: number; name: string } {
  const pc = pitch % 12;
  if (LETTERS.includes(pc)) return { step: stepOf(pitch), name: NAMES[LETTERS.indexOf(pc)] };
  const [below, above] = [stepOf(pitch - 1), stepOf(pitch + 1)];
  const flat = near === above ? true : near === below ? false : flats;
  const step = flat ? above : below;
  return { step, name: `${NAMES[step % 7]}${flat ? '♭' : '♯'}` };
}

/** The name of a key as this song writes it, without the octave. */
export const nameIn = (song: Song, pitch: number) => spell(pitch, keyFifths(song.key).fifths < 0).name;

/** The name of a key that was played by mistake at `beat`, as it is written on the sheet: with the letter of the note beside it, if there is one. */
export function nameOfSlip(song: Song, { pitch, beat, hand }: { pitch: number; beat: number; hand?: Hand }): string {
  const meant = song.notes.find((n) => Math.abs(n.onsetBeats - beat) < 0.05 && (!hand || n.hand === hand) && Math.abs(n.pitch - pitch) === 1 && LETTERS.includes(n.pitch % 12));
  return spell(pitch, keyFifths(song.key).fifths < 0, meant && stepOf(meant.pitch)).name;
}

/** The black key is flat or sharp because of the key signature. */
function inSignature(song: Song, pitch: number): boolean {
  const { fifths } = keyFifths(song.key);
  const { name } = spell(pitch, fifths < 0);
  return name.length > 1 && (fifths < 0 ? 'BEADGCF'.slice(0, -fifths) : 'FCGDAEB'.slice(0, fifths)).includes(name[0]);
}

/** The white key was played where the same letter is flat or sharp: the sign was overlooked. */
export function signOverlooked(song: Song, played: number, wanted: number): boolean {
  if (Math.abs(played - wanted) !== 1 || !LETTERS.includes(played % 12) || LETTERS.includes(wanted % 12)) return false;
  return !inSignature(song, wanted) || nameIn(song, wanted)[0] === nameIn(song, played);
}

/** What to say to somebody who played the key next to the right one. */
export function slipText(song: Song, played: number, wanted: number): string {
  const flat = keyFifths(song.key).fifths < 0;
  // a black key that is not in the key signature most likely has the letter of the white key played for it
  const name = (pitch: number, other: number) => spell(pitch, flat, inSignature(song, pitch) ? undefined : spell(other, flat).step).name;
  const [was, is] = [name(played, wanted), name(wanted, played)];
  const missed = inSignature(song, wanted) && was === is[0];
  return `You played ${was}. Here it is ${is}${missed ? `: the ${is[1]} at the start of the line counts for every ${was}` : ''}.`;
}
