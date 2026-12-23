import { describe, expect, it } from 'vitest';
import { updateTaskProgress, isCleanPass } from '../coach/rules';
import { songFromText } from '../core/music';
import { synthPerformance } from '../core/testing/synth';
import type { PlayedNote, PracticeTask, Session } from '../core/types';
import { createFollower, withoutAbsentHand } from './follow';
import { createMatcher } from './matcher';

const song = songFromText({ id: 's', title: 'S', bpm: 100, right: 'C4:1 D4:1 E4:1 F4:1 | G4:1 A4:1 B4:1 C5:1 | C5:1 B4:1 A4:1 G4:1 | F4:1 E4:1 D4:1 C4:1', left: 'C3:4 | G2:4 | C3:4 | G2:4' });
const PASS = [60, 62, 64, 65, 67, 69, 71, 72];
const feed = (pitches: number[], t = 0, step = 500): PlayedNote[] => pitches.map((pitch, i) => ({ pitch, velocity: 80, onMs: t + i * step }));
const task = (o: Partial<PracticeTask> = {}): PracticeTask => ({ id: 't', songId: 's', measures: [1, 2], hands: 'R', tempoPct: 60, mode: 'wait', reason: '', rule: 'low-accuracy', target: '3 clean runs (0/3)', status: 'open', createdAt: '2026-01-01T00:00:00Z', ...o });
const run = (played: PlayedNote[]) => {
  const m = createMatcher(song, { mode: 'wait', hands: 'R', tempoPct: 100, loop: [1, 2] });
  played.forEach((n) => m.onNote(n));
  const s: Session = { id: 'x', songId: 's', startedAt: '2026-01-02T00:00:00Z', endedAt: '2026-01-02T00:01:00Z', played, matches: m.results.records, settings: m.settings };
  return { m, s };
};

describe('looped passes as clean runs', () => {
  it('three clean passes in one run finish the task', () => {
    const { m, s } = run(feed([...PASS, ...PASS, ...PASS]));
    expect(m.state.lastComplete).toBe(2);
    expect(updateTaskProgress([task()], s, song)[0]).toMatchObject({ status: 'done', target: '3 clean runs (3/3)' });
  });
  it('a poor pass and an unfinished pass do not count, the others do', () => {
    const { s } = run(feed([60, 61, 62, 64, 66, 65, 67, 69, 71, 72, ...PASS, ...PASS, 60, 62, 64, 65, 67]));
    expect(updateTaskProgress([task()], s, song)[0].target).toBe('3 clean runs (2/3)');
    expect([0, 1, 2, 3].map((p) => isCleanPass(task(), s, p, song))).toEqual([false, true, true, false]);
  });
});

describe('going back to the start of a loop', () => {
  it('restarts after a pause when the opening is played again', () => {
    const { m, s } = run([...feed([60, 62, 64, 65]), ...feed(PASS, 5000)]);
    expect(m.state).toMatchObject({ lastComplete: 1, cursor: 0 });
    expect(isCleanPass(task(), s, 1, song)).toBe(true);
    expect(s.matches.filter((x) => x.pass === 1).map((x) => x.playedIndex)).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
  });
  it('one wrong note equal to the opening does not lose the place', () => {
    const { m } = run([...feed([60, 62, 64, 65]), ...feed([60, 67, 69], 5000)]);
    expect(m.state).toMatchObject({ pass: 0, cursor: 6 });
  });
  it('without a pause it is just wrong notes', () => {
    expect(run(feed([60, 62, 64, 65, 60, 62])).m.state).toMatchObject({ pass: 0, cursor: 4 });
  });
});

describe('one hand alone in Both', () => {
  const handOf = (id: string) => song.notes.find((n) => n.id === id)?.hand;
  const passesOf = (played: PlayedNote[]) => {
    const f = createFollower(song);
    played.forEach((n) => f.onNote(n));
    return f.finish().passes;
  };
  it('does not expect the hand that never plays', () => {
    const r = withoutAbsentHand(passesOf(synthPerformance(song, { hands: 'R' })), handOf);
    expect(r.hands).toBe('R');
    expect(r.passes.every((p) => p.expected === 4 && p.hits === 4)).toBe(true);
  });
  it('one bar without the left hand still counts as a miss', () => {
    const played = synthPerformance(song).filter((n) => n.pitch !== 43 || n.onMs > 5000);
    const r = withoutAbsentHand(passesOf(played), handOf);
    expect(r.hands).toBe('both');
    expect(r.passes.find((p) => p.measure === 2)!.notes.filter((n) => n.result === 'missed')).toHaveLength(1);
  });
});
