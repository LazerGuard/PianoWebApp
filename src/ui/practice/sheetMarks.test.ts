import { describe, expect, it } from 'vitest';
import type { Song } from '../../core/types';
import { slipText, spell } from './sheetMarks';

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
