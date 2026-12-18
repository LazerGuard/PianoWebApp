// MusicXML <-> Song conversion. Implemented by the library package (phase 2).
// Other packages may import these signatures now.
import type { Song } from './types';

/** Parse MusicXML text (uncompressed) into a Song. Staff 1 = right hand, staff 2 = left hand. */
export function parseMusicXml(_xml: string, _meta?: Partial<Song>): Song {
  throw new Error('parseMusicXml: not implemented yet');
}

/** Generate a two-staff piano MusicXML document from a Song (used by MIDI and photo import). */
export function songToMusicXml(_song: Song): string {
  throw new Error('songToMusicXml: not implemented yet');
}
