import { describe, expect, it } from 'vitest';
import { songFromText } from '../../core/music';
import { barAtX, inOrder, xAtBeat } from './sheetStrip';

describe('sheet strip positions', () => {
  const points = inOrder([{ beat: 4, x: 200 }, { beat: 0, x: 50 }, { beat: 4, x: 210 }, { beat: 6, x: 190 }, { beat: 8, x: 400 }]);

  it('glides between the notes and never goes back', () => {
    expect(points.map((p) => p.beat)).toEqual([0, 4, 8]);
    expect([-1, 0, 2, 4, 6, 9].map((b) => xAtBeat(points, b))).toEqual([50, 50, 125, 200, 300, 400]);
  });

  it('starts from the first bar in view', () => {
    const song = songFromText({ id: 's', title: 's', right: 'C4:4 | D4:4' });
    expect([0, 60, 200, 390].map((x) => barAtX(song, points, x))).toEqual([1, 2, 2, 2]);
  });
});
