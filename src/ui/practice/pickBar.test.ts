import { describe, expect, it } from 'vitest';
import { barAt } from './pickBar';

// two lines of two bars
const bars = [
  { measure: 1, left: 50, top: 0, width: 100, height: 80 },
  { measure: 2, left: 150, top: 0, width: 100, height: 80 },
  { measure: 3, left: 50, top: 100, width: 100, height: 80 },
  { measure: 4, left: 150, top: 100, width: 100, height: 80 },
];

describe('barAt', () => {
  it('finds the bar under the finger', () => {
    expect(barAt(bars, 100, 40)).toBe(1);
    expect(barAt(bars, 200, 140)).toBe(4);
  });
  it('takes the nearest bar beside the music and between two lines', () => {
    expect(barAt(bars, 5, 140)).toBe(3);
    expect(barAt(bars, 200, 85)).toBe(2);
    expect(barAt(bars, 200, 95)).toBe(4);
  });
  it('ignores the empty space far below the music', () => {
    expect(barAt(bars, 100, 400)).toBeUndefined();
    expect(barAt([], 1, 1)).toBeUndefined();
  });
});
