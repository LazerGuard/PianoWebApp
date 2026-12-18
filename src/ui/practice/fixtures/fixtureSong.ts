// Hand-written 8-bar, two-staff fixture: a MusicXML score and the matching Song (built with songFromText).
import { songFromText } from '../../../core/music';
import type { Song } from '../../../core/types';
import xml from './practiceFixture.musicxml?raw';

export const FIXTURE_RIGHT =
  'C4:1 D4:1 E4:1 F4:1 | G4:2 E4:2 | F4:1 A4:1 G4:1 F4:1 | E4:4 | C4+E4+G4:2 D4:1 E4:1 | F4:2 D4:2 | E4:1 C4:1 D4:1 B3:1 | C4+E4:4';
export const FIXTURE_LEFT = 'C3:4 | G2:4 | F2:4 | C3:4 | C3+G3:4 | D3:4 | G2:4 | C3:4';

export const fixtureMusicXml: string = xml;

export const fixtureSong: Song = {
  ...songFromText({ id: 'fixture-practice', title: 'Practice Fixture in C', bpm: 90, right: FIXTURE_RIGHT, left: FIXTURE_LEFT }),
  composer: 'Test fixture',
  key: 'C major',
  level: 1,
  musicXml: xml,
};
