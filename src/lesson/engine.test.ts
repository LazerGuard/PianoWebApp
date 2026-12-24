import { describe, expect, it } from 'vitest';
import { songFromText } from '../core/music';
import type { MatchRecord, PlayedNote } from '../core/types';
import { createLesson, MAX_TRIES, type LessonEngine } from './engine';
import { gradeAttempt } from './grade';
import { splitSections } from './sections';
import { MODELS, PROFILES } from './testing/learner';
import { coach, loopUntilClean, runLesson, wholePiece } from './testing/simulate';
import type { BarScore, Grade, LessonStep, Outcome } from './types';

const bar = (i: number) => ['C4:1 D4:1 E4:1 F4:1', 'G4:1 F4:1 E4:1 D4:1', 'E4:1 G4:1 C5:1 A4:1', 'F4:1 E4:1 D4:1 B3:1', 'A4:1 G4:1 F4:1 E4:1'][i % 5];
const low = (i: number) => ['C3:2 G2:2', 'F2:2 G2:2', 'A2:4'][i % 3];
const make = (bars: number) => songFromText({
  id: `s${bars}`, bpm: 100,
  right: Array.from({ length: bars }, (_, i) => bar(i)).join(' | '),
  left: Array.from({ length: bars }, (_, i) => low(i)).join(' | '),
});
const song = make(12);

/** An outcome with mistakes in the given bars (all in one hand if asked). */
function result(step: LessonStep, grade: Grade, bad: number[] = [], hand?: 'L' | 'R', extra: Partial<Outcome> = {}): Outcome {
  const bars: BarScore[] = [];
  for (let b = step.bars[0]; b <= step.bars[1]; b++) {
    const e = bad.includes(b) ? 3 : 0;
    bars.push({ bar: b, expected: 6, errors: e, errorsL: hand === 'R' ? 0 : hand === 'L' ? e : e / 2, errorsR: hand === 'L' ? 0 : hand === 'R' ? e : e / 2 });
  }
  return { grade, notes: { clean: 1, ok: 0.9, shaky: 0.75, lost: 0.3 }[grade], timing: step.kind === 'tempo' ? 1 : undefined, pacePct: step.kind === 'notes' ? 50 : undefined, bars, ...extra };
}
const said = (s: LessonStep) => s.say.map((p) => p.id);
const until = (e: LessonEngine, ok: (s: LessonStep) => boolean, max = 200) => {
  for (let i = 0; i < max && !ok(e.step); i++) e.next(e.step.kind === 'listen' ? undefined : result(e.step, 'clean'));
  expect(ok(e.step)).toBe(true);
  return e.step;
};

describe('sections', () => {
  it('cuts a song into parts of about four bars, without a single bar left over', () => {
    expect(splitSections(make(12))).toEqual([[1, 4], [5, 8], [9, 12]]);
    expect(splitSections(make(9))).toEqual([[1, 4], [5, 7], [8, 9]]);
    expect(splitSections(make(1))).toEqual([[1, 1]]);
  });
});

describe('lesson engine', () => {
  it('begins with a look at what the player can do, then takes one hand at a time', () => {
    const e = createLesson(song);
    expect(e.step).toMatchObject({ purpose: 'try', kind: 'notes', hands: 'both', bars: [1, 4] });
    // no idea of the piece: hear the right hand, then play it
    expect(e.next(result(e.step, 'lost', [1, 2, 3, 4]))).toMatchObject({ kind: 'listen', hands: 'R' });
    expect(e.next()).toMatchObject({ kind: 'notes', hands: 'R' });
    expect(e.next(result(e.step, 'clean'))).toMatchObject({ kind: 'tempo', hands: 'R' });
    until(e, (s) => s.hands === 'L');
    expect(e.step).toMatchObject({ kind: 'notes', bars: [1, 4] });
    until(e, (s) => s.hands === 'both');
    expect(e.step.kind).toBe('notes');
    until(e, (s) => s.kind === 'tempo');
    expect(e.step.hands).toBe('both');
  });

  it('lets a player who knows the piece play all of it', () => {
    const e = createLesson(song);
    expect(e.next(result(e.step, 'clean', [], undefined, { pacePct: 95 }))).toMatchObject({ purpose: 'whole', bars: [1, 12] });
  });

  it('goes back to just the bars that were shaky, slower, and then returns', () => {
    const e = createLesson(song);
    const s = until(e, (x) => x.kind === 'tempo' && x.hands === 'both' && x.purpose === 'learn');
    const spot = e.next(result(s, 'shaky', [3]));
    expect(spot).toMatchObject({ purpose: 'spot', reps: 2 });
    expect(spot.bars).toEqual([2, 3]); // with the bar that leads into it
    expect(spot.tempoPct).toBeLessThanOrEqual(s.tempoPct);
    expect(said(spot)).toContain('shaky');
    expect(e.next(result(spot, 'clean'))).toMatchObject({ bars: s.bars, hands: 'both', tempoPct: s.tempoPct });
  });

  it('takes the bar before a hard spot along, also from the part before', () => {
    const e = createLesson(song);
    for (let i = 0; i < 30 && !(e.section === 1 && e.step.kind === 'tempo' && e.step.purpose === 'learn'); i++) e.next(result(e.step, 'clean'));
    const s = e.step;
    expect(s.bars[0]).toBeGreaterThan(1);
    const spot = e.next(result(s, 'shaky', [s.bars[0]]));
    expect(spot).toMatchObject({ purpose: 'spot', bars: [s.bars[0] - 1, s.bars[0]] });
  });

  it('practises the hand that slipped, then both together', () => {
    const e = createLesson(song);
    const s = until(e, (x) => x.kind === 'tempo' && x.hands === 'both' && x.purpose === 'learn');
    expect(e.next(result(s, 'shaky', [2], 'L'))).toMatchObject({ purpose: 'spot', hands: 'L' });
    expect(said(e.step)).toContain('shaky-left');
    expect(e.next(result(e.step, 'clean'))).toMatchObject({ purpose: 'spot', hands: 'both' });
  });

  it('joins parts, reviews old ones, and ends with the whole piece', () => {
    const e = createLesson(make(20));
    const seen = new Set<string>();
    for (let i = 0; i < 200 && !e.finished; i++) {
      seen.add(e.step.purpose);
      e.next(e.step.kind === 'listen' ? undefined : result(e.step, 'clean'));
    }
    expect(e.finished).toBe(true);
    expect([...seen]).toEqual(expect.arrayContaining(['learn', 'join', 'review', 'whole']));
  });

  it('never traps a player: whatever goes wrong, it moves on', () => {
    for (const grade of ['ok', 'shaky', 'lost'] as const) {
      const e = createLesson(song);
      let same = 0;
      let prev = '';
      for (let i = 0; i < 300 && e.step.purpose !== 'whole'; i++) {
        const key = JSON.stringify([e.step.kind, e.step.bars, e.step.hands, e.step.tempoPct]);
        same = key === prev ? same + 1 : 0;
        prev = key;
        expect(same).toBeLessThanOrEqual(MAX_TRIES + 2);
        e.next(e.step.kind === 'listen' ? undefined : result(e.step, grade, [e.step.bars[0]], undefined, { notes: grade === 'ok' ? 0.86 : 0.4 }));
      }
      expect(e.step.purpose).toBe('whole');
    }
  });

  it('starts the next lesson with what was learned, and starts over when the song has changed', () => {
    const e = createLesson(song);
    until(e, (s) => s.bars[0] === 5);
    const saved = e.save();
    const again = createLesson(song, saved);
    expect(again.step).toMatchObject({ purpose: 'review', bars: [1, 4] });
    expect(said(again.step)[0]).toBe('welcome-back');
    expect(createLesson(make(13), saved).step.purpose).toBe('try');
  });

  it('obeys: play it, easier, move on', () => {
    const e = createLesson(song);
    expect(e.command('show')).toMatchObject({ kind: 'listen', bars: [1, 4] });
    expect(e.next()).toMatchObject({ kind: 'notes', bars: [1, 4], hands: 'both' });
    expect(e.command('easier')).toMatchObject({ hands: 'R' });
    const before = e.step;
    const after = e.command('skip');
    expect([after.kind, after.hands]).not.toEqual([before.kind, before.hands]);
  });
});

describe('grading', () => {
  const step = (p: Partial<LessonStep>): LessonStep => ({ id: 1, kind: 'tempo', purpose: 'learn', bars: [1, 1], hands: 'R', tempoPct: 100, reps: 1, say: [], ...p });
  const ids = song.notes.filter((n) => n.measure === 1 && n.hand === 'R');
  const played = (off: number[]): PlayedNote[] => ids.map((n, i) => ({ pitch: n.pitch, velocity: 60, onMs: 1000 + i * 600 + off[i] }));
  const records = (off: number[]): MatchRecord[] => ids.map((n, i) => ({ scoreNoteId: n.id, playedIndex: i, result: Math.abs(off[i]) > 80 ? 'late' : 'correct', timingMs: off[i], pass: 0 }));

  it('forgives a constant delay, but not uneven timing', () => {
    const late = [100, 105, 95, 100];
    expect(gradeAttempt(song, step({}), { records: records(late), played: played(late) }).grade).toBe('clean');
    const uneven = [-150, 160, -140, 170];
    expect(gradeAttempt(song, step({}), { records: records(uneven), played: played(uneven) }).grade).not.toBe('clean');
  });

  it('blames the hand whose key was nearest', () => {
    const l = song.notes.find((n) => n.measure === 1 && n.hand === 'L')!;
    const o = gradeAttempt(song, step({ kind: 'notes', hands: 'both' }), { records: [{ scoreNoteId: l.id, playedIndex: 0, result: 'wrong', pass: 0 }], played: [{ pitch: ids[0].pitch + 1, velocity: 60, onMs: 0 }], stopped: true });
    expect(o.bars[0].errorsR).toBeGreaterThan(0);
  });
});

// Simulated learners show how the coach behaves, not that people learn faster with it.
describe('simulated lessons', () => {
  const run = (make: typeof coach, minutes: number) => PROFILES.slice(0, 4).flatMap((p) => [MODELS[0], MODELS[1]].map((m) => runLesson(song, p, m, make, 3, minutes)));
  const mean = (rs: { after: number }[]) => rs.reduce((a, r) => a + r.after, 0) / rs.length;

  it('over several lessons, brings learners as far as playing through or looping', () => {
    const c = run(coach, 90);
    expect(mean(c)).toBeGreaterThan(0.9);
    expect(mean(c)).toBeGreaterThan(mean(run(wholePiece, 90)) - 0.01);
    expect(mean(c)).toBeGreaterThan(mean(run(loopUntilClean, 90)) - 0.01);
  });
  it('rarely lets an exercise fall apart', () => {
    for (const r of run(coach, 30)) expect(r.lost).toBeLessThan(0.25);
  });
});
