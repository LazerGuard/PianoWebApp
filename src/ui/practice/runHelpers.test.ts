import { describe, expect, it } from 'vitest';
import { songFromText } from '../../core/music';
import type { MatchRecord, PlayedNote } from '../../core/types';
import { countInOf, createOpeningDetector, openingPitches, trimRun } from './runHelpers';

const song = songFromText({ id: 's', title: 'S', bpm: 100, right: 'E4:1 E4:1 F4:1 G4:1 | C4:4', left: 'C3:4 | G2:4' });
const n = (pitch: number, onMs: number): PlayedNote => ({ pitch, onMs, velocity: 80 });

describe('starting from the piano', () => {
  it('knows the opening chord of the range and hand', () => {
    expect(openingPitches(song, 'both').sort()).toEqual([48, 64]);
    expect(openingPitches(song, 'R')).toEqual([64]);
    expect(openingPitches(song, 'both', [2, 2]).sort()).toEqual([43, 60]);
  });
  it('starts on the whole opening chord only', () => {
    const d = createOpeningDetector([48, 64]);
    expect(d(n(64, 0))).toBeUndefined();
    expect(d(n(60, 100))).toBeUndefined(); // another note: noodling
    expect(d(n(48, 200))).toBeUndefined();
    expect(d(n(64, 300))?.map((x) => x.pitch)).toEqual([48, 64]);
  });
  it('does not join notes that are far apart', () => {
    const d = createOpeningDetector([48, 64]);
    d(n(64, 0));
    expect(d(n(48, 3000))).toBeUndefined();
    expect(d(n(64, 3100))).toHaveLength(2);
  });
});

describe('trimRun', () => {
  const hit = (pass: number, i: number): MatchRecord => ({ scoreNoteId: `n${i}`, playedIndex: i, result: 'correct', pass });
  const miss = (pass: number): MatchRecord => ({ scoreNoteId: 'm', result: 'missed', pass });
  it('drops the misses caused by reaching for Stop, and silent repeats', () => {
    const r = trimRun([hit(0, 0), hit(1, 1), miss(1), miss(1), miss(2)], [{ pass: 0, complete: true }, { pass: 1, complete: false }], false);
    expect(r).toEqual([hit(0, 0), hit(1, 1)]);
  });
  it('keeps real misses, also at the end of a complete run', () => {
    const all = [hit(0, 0), miss(0), hit(0, 1), miss(0)];
    expect(trimRun(all, [{ pass: 0, complete: true }], false)).toEqual(all);
    expect(trimRun(all, [{ pass: 0, complete: true }], true)).toEqual(all.slice(0, 3));
  });
});

describe('countInOf', () => {
  it('clicks one bar, also in 6/8', () => {
    expect(countInOf({ lengthBeats: 4, timeSig: [4, 4] }, 100)).toEqual({ beatsPerBar: 4, clickMs: 600, clicks: 4 });
    expect(countInOf({ lengthBeats: 3, timeSig: [6, 8] }, 100)).toEqual({ beatsPerBar: 6, clickMs: 300, clicks: 6 });
  });
  it('counts up to a pickup bar', () => {
    expect(countInOf({ lengthBeats: 1, timeSig: [4, 4] }, 100)).toEqual({ beatsPerBar: 4, clickMs: 600, clicks: 7 });
  });
});
