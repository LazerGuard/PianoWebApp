import { describe, expect, it } from 'vitest';
import { beatsToMs, groupChords, playableNotes, songFromText } from '../core/music';
import { synthPerformance, type SynthOptions } from '../core/testing/synth';
import type { PlayedNote, SessionSettings, Song } from '../core/types';
import { computeWindows, createMatcher, type MatcherOptions } from './matcher';

const RIGHT = 'C4:1 D4:1 E4:1 F4:1 | G4:2 E4:2 | F4:1 A4:1 G4:1 F4:1 | E4:4 | C4+E4+G4:2 D4:1 E4:1 | F4:2 D4:2 | E4:1 C4:1 D4:1 B3:1 | C4+E4:4';
const LEFT = 'C3:4 | G2:4 | F2:4 | C3:4 | C3+G3:4 | D3:4 | G2:4 | C3:4';
const song = songFromText({ bpm: 100, right: RIGHT, left: LEFT });
const longSong = songFromText({ bpm: 100, right: [RIGHT, RIGHT, RIGHT, RIGHT].join(' | '), left: [LEFT, LEFT, LEFT, LEFT].join(' | ') });

const base: SessionSettings = { mode: 'playalong', hands: 'both', tempoPct: 100 };

function runPlayAlong(s: Song, settings: Partial<SessionSettings>, played: PlayedNote[], startMs = 1000, opts?: MatcherOptions, endMs?: number) {
  const m = createMatcher(s, { ...base, ...settings }, opts);
  m.start(startMs);
  for (const p of played) {
    m.tick(p.onMs);
    m.onNote(p);
  }
  const last = played.length ? played[played.length - 1].onMs : startMs;
  m.tick(endMs ?? last + 5000);
  return m;
}
const perf = (s: Song, o: SynthOptions = {}) => synthPerformance(s, { startMs: 1000, ...o });

describe('play-along matcher', () => {
  const n = playableNotes(song).length;

  it('clean performance: everything correct', () => {
    const m = runPlayAlong(song, {}, perf(song));
    const r = m.results;
    expect(r.counts).toEqual({ correct: n, early: 0, late: 0, wrong: 0, missed: 0, extra: 0 });
    expect(r.accuracy).toBe(1);
    expect(r.records.every((x) => x.timingMs !== undefined && Math.abs(x.timingMs) < 1)).toBe(true);
    expect(m.state.finished).toBe(true);
    expect(r.passes).toHaveLength(1);
    expect(r.passes[0].complete).toBe(true);
  });

  it('40 ms jitter is still (almost) all correct, nothing missed', () => {
    const r = runPlayAlong(song, {}, perf(song, { jitterMs: 40, seed: 3 })).results;
    expect(r.counts.missed + r.counts.wrong + r.counts.extra).toBe(0);
    expect(r.counts.correct / n).toBeGreaterThan(0.85);
  });

  it('dragging produces late with positive timing, rushing produces early with negative timing', () => {
    const drag = runPlayAlong(song, {}, perf(song, { driftMsPerBeat: 6 })).results;
    expect(drag.counts.late).toBeGreaterThan(5);
    expect(drag.counts.early).toBe(0);
    expect(drag.counts.missed).toBe(0);
    for (const x of drag.records.filter((x) => x.result === 'late')) expect(x.timingMs!).toBeGreaterThan(80);

    const rush = runPlayAlong(song, {}, perf(song, { driftMsPerBeat: -6 })).results;
    expect(rush.counts.early).toBeGreaterThan(5);
    expect(rush.counts.late).toBe(0);
    for (const x of rush.records.filter((x) => x.result === 'early')) expect(x.timingMs!).toBeLessThan(-80);
  });

  it('wrong / missed / extra rates give plausible counts', () => {
    const N = playableNotes(longSong).length;
    const r = runPlayAlong(longSong, {}, perf(longSong, { wrongRate: 0.1, missRate: 0.1, extraRate: 0.1, jitterMs: 15, seed: 11 })).results;
    const within = (v: number, lo: number, hi: number) => {
      expect(v).toBeGreaterThanOrEqual(lo);
      expect(v).toBeLessThanOrEqual(hi);
    };
    within(r.counts.missed, 0.04 * N, 0.2 * N);
    within(r.counts.wrong, 0.04 * N, 0.3 * N);
    within(r.counts.extra, 0.01 * N, 0.2 * N);
    within(r.counts.correct + r.counts.early + r.counts.late, 0.6 * N, 0.9 * N);
    // every expected note is resolved exactly once as hit, missed or (first) wrong attempt
    const resolved = new Set(r.records.filter((x) => x.scoreNoteId && x.result !== 'extra').map((x) => x.scoreNoteId));
    expect(resolved.size).toBe(N);
  });

  it('only one hand is expected with a hands filter', () => {
    const nR = playableNotes(song, 'R').length;
    const r = runPlayAlong(song, { hands: 'R' }, perf(song, { hands: 'R' })).results;
    expect(r.counts.correct).toBe(nR);
    expect(r.counts.missed).toBe(0);
    const ids = new Set(song.notes.filter((x) => x.hand === 'L').map((x) => x.id));
    expect(r.records.some((x) => x.scoreNoteId && ids.has(x.scoreNoteId))).toBe(false);

    const l = runPlayAlong(song, { hands: 'L' }, [], 1000, undefined, 60000).results;
    expect(l.counts.missed).toBe(playableNotes(song, 'L').length);
  });

  it('chords played with 20 ms spread are correct', () => {
    const r = runPlayAlong(song, {}, perf(song, { chordSpreadMs: 20, seed: 5 })).results;
    expect(r.counts.correct).toBe(n);
  });

  it('loops a bar range and records each pass', () => {
    const loopSettings: Partial<SessionSettings> = { loop: [3, 4] };
    const passLen = beatsToMs(8, 100);
    const pass1 = perf(song, { fromMeasure: 3, toMeasure: 4, startMs: 1000 });
    const pass2 = perf(song, { fromMeasure: 3, toMeasure: 4, startMs: 1000 + passLen, driftMsPerBeat: 30 });
    const m = createMatcher(song, { ...base, ...loopSettings });
    m.start(1000);
    for (const p of [...pass1, ...pass2]) {
      m.tick(p.onMs);
      m.onNote(p);
    }
    m.tick(1000 + 2 * passLen + 300);
    const r = m.results;
    const perPass = playableNotes(song).filter((x) => x.measure >= 3 && x.measure <= 4).length;
    expect(r.passes.length).toBeGreaterThanOrEqual(2);
    expect(r.passes[0].counts.correct).toBe(perPass);
    expect(r.passes[0].complete).toBe(true);
    expect(r.passes[1].counts.correct + r.passes[1].counts.late).toBe(perPass);
    expect(r.passes[1].counts.late).toBeGreaterThan(0);
    // third pass started with nothing played: its early notes are missed
    expect(r.passes[2]?.counts.missed ?? 0).toBeGreaterThan(0);
    expect(m.positionAt(1000 + passLen + beatsToMs(1, 100))).toBeCloseTo(song.measures[2].startBeats + 1, 5);
    expect(m.state.finished).toBe(false);
  });

  it('extra note with nothing due is "extra", wrong pitch while due is "wrong"', () => {
    const m = createMatcher(song, base);
    m.start(1000);
    expect(m.onNote({ pitch: 61, velocity: 60, onMs: 1010 })[0].result).toBe('wrong');
    expect(m.onNote({ pitch: 60, velocity: 60, onMs: 1020 }).map((x) => x.result)).toEqual(['correct']);
    expect(m.onNote({ pitch: 90, velocity: 60, onMs: 1300 })[0].result).toBe('extra');
    const late = m.onNote({ pitch: 62, velocity: 60, onMs: 1600 + 150 });
    expect(late[late.length - 1]).toMatchObject({ result: 'late', timingMs: 150 });
  });

  it('timing windows widen at slow tempo (capped) and with the user scale', () => {
    expect(computeWindows(100)).toEqual({ correctMs: 80, acceptMs: 250 });
    expect(computeWindows(50).correctMs).toBe(160);
    expect(computeWindows(40).correctMs).toBe(160);
    expect(computeWindows(100, { timingWindowScale: 1.5 }).acceptMs).toBe(375);
    // at 50% tempo a 140 ms deviation is still correct
    const p = perf(song, { tempoPct: 50, driftMsPerBeat: 140 / 31 });
    const r = runPlayAlong(song, { tempoPct: 50 }, p).results;
    expect(r.counts.correct).toBe(n);
  });

  it('miss grace delays misses', () => {
    const m = createMatcher(song, base, { missGraceMs: 100 });
    m.start(1000);
    expect(m.tick(1000 + 300)).toEqual([]);
    expect(m.tick(1000 + 360).map((x) => x.result)).toEqual(['missed', 'missed']);
  });
});

describe('wait mode', () => {
  const wait: SessionSettings = { mode: 'wait', hands: 'both', tempoPct: 100 };
  const chords = groupChords(playableNotes(song));

  it('advances only when the whole chord is played, any order; wrong notes do not advance', () => {
    const m = createMatcher(song, wait);
    m.start(0);
    expect(m.state.expected.map((x) => x.pitch)).toEqual([48, 60]);
    let t = 100;
    const play = (pitch: number) => m.onNote({ pitch, velocity: 70, onMs: (t += 500) });
    expect(play(61)[0].result).toBe('wrong');
    expect(m.state.cursor).toBe(0);
    expect(play(60)[0].result).toBe('correct');
    expect(m.state.pendingPitches).toEqual([48]);
    expect(play(60)).toEqual([]); // re-strike: harmless
    play(48);
    expect(m.state.cursor).toBe(1);
    expect(m.state.expected.map((x) => x.pitch)).toEqual([62]);
    // play the rest correctly, in reverse order inside chords, with a few wrong notes in between
    for (const [i, c] of chords.slice(1).entries()) {
      if (i % 4 === 0) play(100);
      for (const note of [...c].reverse()) play(note.pitch);
    }
    const r = m.results;
    expect(m.state.finished).toBe(true);
    expect(r.counts.correct).toBe(playableNotes(song).length);
    expect(r.counts.wrong).toBe(1 + Math.ceil((chords.length - 1) / 4));
    expect(r.counts.missed + r.counts.early + r.counts.late).toBe(0);
    expect(m.tick(1e9)).toEqual([]);
  });

  it('works with a synthetic chord-spread performance and a hands filter', () => {
    const m = createMatcher(song, { ...wait, hands: 'L' });
    m.start(0);
    for (const p of synthPerformance(song, { hands: 'L', chordSpreadMs: 20 })) m.onNote(p);
    expect(m.results.counts.correct).toBe(playableNotes(song, 'L').length);
    expect(m.state.finished).toBe(true);
  });

  it('loops back to the first bar of the range and counts passes', () => {
    const m = createMatcher(song, { ...wait, loop: [2, 3] });
    m.start(0);
    expect(m.state.measure).toBe(2);
    const loopNotes = synthPerformance(song, { fromMeasure: 2, toMeasure: 3 });
    for (const p of [...loopNotes, ...loopNotes.map((x) => ({ ...x, onMs: x.onMs + 10000 }))]) m.onNote(p);
    const r = m.results;
    expect(r.passes.length).toBe(3);
    expect(r.passes[0].complete && r.passes[1].complete).toBe(true);
    expect(r.passes[0].counts.correct).toBe(loopNotes.length);
    expect(m.state.pass).toBe(2);
    expect(m.state.cursor).toBe(0);
    expect(m.state.measure).toBe(2);
    expect(m.state.finished).toBe(false);
  });
});

describe('one hand practised, the other one played along', () => {
  const two = songFromText({ bpm: 60, right: 'C5:1 D5:1 E5:2', left: 'C3:1 G3:1 C3:2' });
  const at = (pitch: number, onMs: number) => ({ pitch, velocity: 60, onMs });
  it.each(['wait', 'playalong'] as const)('%s: leaves the notes of the other hand out', (mode) => {
    const m = createMatcher(two, { mode, hands: 'R', tempoPct: 100, loop: [1, 1] });
    m.start(0);
    const out = [at(48, 10), at(72, 20), at(55, 990), at(74, 1000), at(76, 2000), at(48, 2010)].flatMap((n) => m.onNote(n));
    m.tick(3500);
    expect(out.map((r) => r.result)).toEqual(['correct', 'correct', 'correct']);
    expect(m.results.otherHand).toEqual({ played: mode === 'wait' ? 2 : 3, expected: 3, wrong: 0 });
  });
  it.each(['wait', 'playalong'] as const)('%s: a slip of the other hand is not scored, a slip of this hand is', (mode) => {
    const m = createMatcher(two, { mode, hands: 'R', tempoPct: 100, loop: [1, 1] });
    m.start(0);
    expect(m.onNote(at(54, 0))).toEqual([]);
    expect(m.results.otherHand.wrong).toBe(1);
    expect(m.onNote(at(71, 10)).map((r) => r.result)).toEqual(['wrong']);
  });
});

describe('wait mode, following on after a mistake', () => {
  const tune = songFromText({ bpm: 100, right: 'C4:1 D4:1 E4:1 F4:1 | G4:1 E4:1 F4:1 D4:1 | A4:1 G4:1 B4:1 C5:1', left: 'C3:2 G2:2 | C3:2 G2:2 | F2:2 G2:2' });
  const run = (hands: 'R' | 'both', pitches: number[]) => {
    const m = createMatcher(tune, { mode: 'wait', hands, tempoPct: 100, loop: [1, 3] }, { followOn: true });
    m.start(0);
    pitches.forEach((pitch, i) => m.onNote({ pitch, velocity: 60, onMs: i * 400 }));
    return m.results;
  };
  const RIGHT = [60, 62, 64, 65, 67, 64, 65, 62, 69, 67, 71, 72];

  it('one wrong key costs one note when the player plays on', () => {
    const r = run('R', RIGHT.map((p, i) => (i === 2 ? 63 : p)));
    expect(r.counts).toMatchObject({ correct: 11, wrong: 1, missed: 0 });
    expect(r.passes[0].complete).toBe(true);
  });
  it('a note left out is missed, and the rest counts', () => {
    const r = run('R', RIGHT.filter((_, i) => i !== 4));
    expect(r.counts).toMatchObject({ correct: 11, wrong: 0, missed: 1 });
  });
  it('a slip onto the next note, put right at once, does not move on', () => {
    const r = run('R', [60, 62, 65, 64, ...RIGHT.slice(3)]);
    expect(r.counts).toMatchObject({ correct: 12, wrong: 1, missed: 0 });
  });
  it('a mistake in the last note but one still ends the exercise', () => {
    expect(run('R', RIGHT.map((p, i) => (i === 10 ? 70 : p))).passes[0].complete).toBe(true);
  });
  it('goes back with a player who starts again from an earlier bar', () => {
    const r = run('R', [...RIGHT.slice(0, 7), 61, ...RIGHT.slice(4)]);
    expect(r.passes[0].complete).toBe(true);
    expect(r.counts.wrong).toBe(1);
  });
  it('one hand asked, both played, one slip', () => {
    const r = run('R', [48, 60, 62, 43, 63, 65, 48, 67, 64, 43, 65, 62, 41, 69, 67, 43, 71, 72]);
    expect(r.counts).toMatchObject({ correct: 11, wrong: 1, missed: 0 });
    expect(r.otherHand).toEqual({ played: 6, expected: 6, wrong: 0 });
  });
  it('without the option, the cursor waits as before', () => {
    const m = createMatcher(tune, { mode: 'wait', hands: 'R', tempoPct: 100, loop: [1, 3] });
    m.start(0);
    [60, 63, 64, 65].forEach((pitch, i) => m.onNote({ pitch, velocity: 60, onMs: i * 400 }));
    expect(m.state.cursor).toBe(1);
  });
});
