import { describe, expect, it } from 'vitest';
import type { Song } from './types';
import { songFromText } from './music';
import { nameOfSlip, signOverlooked, slipText, spell } from './spelling';

describe('spell', () => {
  it('names white keys', () => expect(spell(60, false)).toEqual({ step: 35, name: 'C' }));
  it('writes a black key as a sharp, or as a flat in flat keys', () => {
    expect(spell(61, false)).toEqual({ step: 35, name: 'C♯' });
    expect(spell(61, true)).toEqual({ step: 36, name: 'D♭' });
  });
  it('prefers the letter of the note that was meant', () => {
    expect(spell(70, false, spell(71, false).step).name).toBe('B♭');
    expect(spell(66, true, spell(65, false).step).name).toBe('F♯');
  });
});

describe('slipText', () => {
  const say = (key: string, played: number, wanted: number) => slipText({ key } as Song, played, wanted);
  it('points to the key signature when a flat or sharp was forgotten', () => {
    expect(say('F major', 59, 58)).toBe('You played B. Here it is B♭: the ♭ at the start of the line counts for every B.');
    expect(say('D major', 60, 61)).toBe('You played C. Here it is C♯: the ♯ at the start of the line counts for every C.');
    expect(say('E minor', 65, 66)).toContain('every F');
  });
  it('only names the keys otherwise', () => {
    expect(say('F major', 57, 58)).toBe('You played A. Here it is B♭.');
    expect(say('F major', 60, 61)).toBe('You played C. Here it is C♯.');
    expect(say('C major', 64, 65)).toBe('You played E. Here it is F.');
  });
});

describe('signOverlooked', () => {
  const song = { key: 'F major' } as Song;
  it('is the white key of the same letter', () => {
    expect(signOverlooked(song, 59, 58)).toBe(true); // B for B flat
    expect(signOverlooked(song, 57, 58)).toBe(false); // A for B flat: just the wrong key
    expect(signOverlooked(song, 60, 61)).toBe(true); // C for a C sharp written in the music
    expect(signOverlooked(song, 64, 65)).toBe(false);
  });
});

it('names a wrong key like the sheet does', () => {
  const song = { ...songFromText({ right: 'F4:1 A4:1' }), key: 'F major' };
  expect(nameOfSlip(song, { pitch: 66, beat: 0, hand: 'R' })).toBe('F♯');
  expect(nameOfSlip(song, { pitch: 66, beat: 1, hand: 'R' })).toBe('G♭');
});
