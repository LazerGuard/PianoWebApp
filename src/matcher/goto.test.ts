import { describe, expect, it } from 'vitest';
import { songFromText } from '../core/music';
import { synthPerformance } from '../core/testing/synth';
import type { PlayedNote } from '../core/types';
import { createFollower, positionAtBar } from './follow';
import { createMatcher } from './matcher';

// Bars 1-2 come back as bars 5-6.
const song = songFromText({
  id: 'goto', bpm: 100,
  right: 'C4:1 D4:1 E4:1 F4:1 | G4:1 A4:1 B4:1 C5:1 | E5:1 C5:1 A4:1 F4:1 | D4:1 B3:1 G3:1 B3:1 | C4:1 D4:1 E4:1 F4:1 | G4:1 A4:1 B4:1 C5:1 | D5:1 F5:1 A5:1 F5:1 | C5:4',
});
const bars = (from: number, to: number, startMs: number): PlayedNote[] => {
  const ns = synthPerformance(song, { fromMeasure: from, toMeasure: to });
  return ns.map((n) => ({ ...n, onMs: n.onMs - ns[0].onMs + startMs, offMs: undefined }));
};
const key = (pitch: number, onMs: number): PlayedNote => ({ pitch, velocity: 80, onMs });
const finals = (f: ReturnType<typeof createFollower>) => f.state.passes.filter((p) => p.final).map((p) => p.measure);

describe('going to a bar in follow mode', () => {
  it('shows the bar at once and scores what was played before', () => {
    const f = createFollower(song);
    bars(1, 3, 0).forEach((n) => f.onNote(n));
    const st = f.goTo(7);
    expect(st.position).toEqual({ measure: 7, beat: 24, nextBeat: 24, expected: [74] });
    expect(finals(f)).toEqual([1, 2, 3]);
  });
  it.each([1, 5])('follows from the chosen copy of a repeated passage (bar %i)', (bar) => {
    const f = createFollower(song);
    bars(3, 4, 0).forEach((n) => f.onNote(n));
    f.goTo(bar);
    const seen = bars(bar, bar + 2, 6000).map((n) => f.onNote(n).position!.measure);
    expect(seen).toEqual([0, 1, 2].flatMap((d) => [bar + d, bar + d, bar + d, bar + d]));
    f.finish();
    expect(finals(f)).toEqual([3, 4, bar, bar + 1, bar + 2]);
  });
  it.each([1, 5, 7])('a wrong first note does not lead away from bar %i', (bar) => {
    const f = createFollower(song);
    bars(3, 4, 0).forEach((n) => f.onNote(n));
    f.goTo(bar);
    expect(f.onNote(key(76, 6000)).position!.measure).toBe(bar); // E5: only in bar 3
    const seen = bars(bar, bar, 7000).map((n) => f.onNote(n).position!.measure);
    expect(seen).toEqual([bar, bar, bar, bar]);
  });
  it('still follows a player who goes somewhere else', () => {
    const f = createFollower(song);
    f.goTo(7);
    const seen = bars(3, 4, 0).map((n) => f.onNote(n).position!.measure);
    expect(seen.at(-1)).toBe(4);
  });
  it('goes to the next bar with notes, and nowhere when there is none', () => {
    const s = songFromText({ id: 'rest', bpm: 100, right: 'C4:4 | r:4 | D4:4', left: 'C3:4 | r:4 | r:4' });
    expect(positionAtBar(s, 'R', 2)?.measure).toBe(3);
    expect(positionAtBar(s, 'L', 2)).toBeUndefined();
  });
});

describe('starting a run from a bar', () => {
  it('waits at that bar and finishes at the end of the piece', () => {
    const m = createMatcher(song, { mode: 'wait', hands: 'both', tempoPct: 100 }, { startMeasure: 7 });
    expect(m.state.measure).toBe(7);
    bars(7, 8, 0).forEach((n) => m.onNote(n));
    expect(m.state.finished).toBe(true);
    expect(m.results.accuracy).toBe(1);
  });
});
