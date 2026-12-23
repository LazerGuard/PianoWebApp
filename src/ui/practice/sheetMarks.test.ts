import { describe, expect, it } from 'vitest';
import { spell } from './sheetMarks';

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
