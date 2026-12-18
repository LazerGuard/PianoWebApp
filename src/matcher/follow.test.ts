import { describe, expect, it } from 'vitest';
import { playableNotes, songFromText } from '../core/music';
import { synthPerformance } from '../core/testing/synth';
import type { PlayedNote, Song } from '../core/types';
import { catalogEntryToSong, loadCatalogEntries } from '../library/catalog';
import { buildIndex } from '../detect/index';
import { createTracker } from '../detect/tracker';
import { createFollower, followTotals, SILENCE_CLOSE_MS, type BarPass, type FollowOptions, type TrackInfo } from './follow';

// 8 bars, no repeated bars, both hands.
const song: Song = songFromText({
  id: 'follow-test',
  bpm: 100,
  right: 'C4:1 D4:1 E4:1 F4:1 | G4:1 A4:1 G4:1 F4:1 | E4:1 G4:1 C5:1 B4:1 | A4:1 F4:1 D4:1 B3:1 | C4:1 E4:1 G4:1 E4:1 | F4:1 A4:1 C5:1 A4:1 | G4:1 B4:1 D5:1 B4:1 | C5:4',
  left: 'C3:2 G3:2 | E3:2 C3:2 | A2:2 E3:2 | F2:2 G2:2 | C3:2 E3:2 | F3:2 A2:2 | G2:2 D3:2 | C3:4',
});

function run(s: Song, played: PlayedNote[], opts: FollowOptions = {}) {
  const f = createFollower(s, opts);
  played.forEach((n, i) => f.onNote(n, i));
  f.finish();
  return f;
}
const finalsOf = (f: ReturnType<typeof createFollower>) => f.state.passes.filter((p) => p.final);
const byBar = (passes: BarPass[]) => {
  const m = new Map<number, BarPass[]>();
  for (const p of passes) m.set(p.measure, [...(m.get(p.measure) ?? []), p]);
  return m;
};
const kinds = (p: BarPass) => {
  const c: Record<string, number> = {};
  for (const n of p.notes) c[n.result] = (c[n.result] ?? 0) + 1;
  if (p.extras.length) c.extra = p.extras.length;
  return c;
};

describe('follow mode scoring', () => {
  it('clean playing: every bar scored once, all correct (bar 1 included although the tracker locks late)', () => {
    const played = synthPerformance(song, { jitterMs: 12, seed: 3 });
    const f = run(song, played);
    const passes = finalsOf(f);
    expect(passes.map((p) => p.measure)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    for (const p of passes) expect(kinds(p)).toEqual({ correct: p.expected });
    expect(followTotals(passes).accuracy).toBe(1);
    const recs = f.records();
    expect(recs.length).toBe(playableNotes(song).length);
    expect(recs.every((r) => r.result === 'correct' && r.playedIndex !== undefined)).toBe(true);
    expect(f.jumps()).toEqual([]);
    expect(f.tempoBpm()).toBeGreaterThan(95);
    expect(f.tempoBpm()).toBeLessThan(105);
  });

  it('bars are scored while playing: a bar is final shortly after the player moves on', () => {
    const played = synthPerformance(song, { toMeasure: 4 });
    const f = createFollower(song);
    // up to and including the 2nd note of bar 3 (bar 3 starts at played index: bars 1-2 have 6+... notes)
    const bar3Start = played.findIndex((n) => n.onMs >= 1000 + 8 * 600 - 1);
    for (let i = 0; i <= bar3Start + 2; i++) f.onNote(played[i], i);
    const finals = finalsOf(f).map((p) => p.measure);
    expect(finals).toContain(1);
    expect(finals).toContain(2);
    expect(finals).not.toContain(3);
  });

  it('wrong, missed and extra notes are counted in the right bar', () => {
    const played = synthPerformance(song, { toMeasure: 5, seed: 5 }).map((n) => ({ ...n }));
    const rh = (bar: number, k: number) => {
      const target = playableNotes(song, 'R').filter((n) => n.measure === bar)[k];
      const t = 1000 + (target.onsetBeats * 60000) / 100;
      return played.findIndex((n) => Math.abs(n.onMs - t) < 1 && n.pitch === target.pitch);
    };
    played[rh(2, 1)].pitch += 1; // bar 2: A4 -> A#4 (wrong)
    played.splice(rh(3, 2), 1); // bar 3: C5 missed
    const t = played[rh(4, 1)].onMs + 150;
    played.push({ pitch: 90, velocity: 60, onMs: t, offMs: t + 100 }); // bar 4: extra
    played.sort((a, b) => a.onMs - b.onMs);
    const f = run(song, played);
    const bars = byBar(finalsOf(f));
    expect([...bars.keys()]).toEqual([1, 2, 3, 4, 5]);
    expect(kinds(bars.get(1)![0])).toEqual({ correct: 6 });
    expect(kinds(bars.get(2)![0])).toEqual({ correct: 5, wrong: 1 });
    expect(kinds(bars.get(3)![0])).toEqual({ correct: 5, missed: 1 });
    expect(kinds(bars.get(4)![0])).toEqual({ correct: 6, extra: 1 });
    expect(kinds(bars.get(5)![0])).toEqual({ correct: 6 });
    const recs = f.records();
    expect(recs.filter((r) => r.result === 'wrong')).toHaveLength(1);
    expect(recs.filter((r) => r.result === 'extra')).toHaveLength(1);
  });

  it('a jump back to bar 3 scores bar 3 again as a new pass', () => {
    const a = synthPerformance(song, { toMeasure: 5, seed: 1 });
    const end = a[a.length - 1].onMs + 600;
    const b = synthPerformance(song, { fromMeasure: 3, toMeasure: 5, startMs: end, seed: 2 });
    const f = run(song, [...a, ...b]);
    const passes = finalsOf(f);
    const bars = byBar(passes);
    expect(bars.get(3)).toHaveLength(2);
    expect(bars.get(4)).toHaveLength(2);
    expect(bars.get(1)).toHaveLength(1);
    for (const p of passes) expect(p.hits).toBe(p.expected);
    expect(f.jumps()).toEqual([expect.objectContaining({ fromMeasure: 5, toMeasure: 3 })]);
    // the latest pass of bar 3 is the second one
    expect(bars.get(3)![1].id).toBeGreaterThan(bars.get(3)![0].id);
  });

  it('a jump after a pause also starts a new pass, and the pause closes the open bar', () => {
    const a = synthPerformance(song, { toMeasure: 3, seed: 1 });
    const f = createFollower(song);
    a.forEach((n, i) => f.onNote(n, i));
    const last = a[a.length - 1].onMs;
    expect(finalsOf(f).map((p) => p.measure)).not.toContain(3);
    f.tick(last + SILENCE_CLOSE_MS + 10);
    expect(finalsOf(f).map((p) => p.measure)).toEqual([1, 2, 3]);
    const b = synthPerformance(song, { fromMeasure: 2, toMeasure: 3, startMs: last + 5000, seed: 4 });
    b.forEach((n, i) => f.onNote(n, a.length + i));
    f.finish();
    expect(finalsOf(f).map((p) => p.measure)).toEqual([1, 2, 3, 2, 3]);
    expect(f.jumps()).toEqual([expect.objectContaining({ fromMeasure: 3, toMeasure: 2 })]);
  });

  it('slow and rubato playing does not create timing errors', () => {
    const played = synthPerformance(song, { tempoPct: 45, driftMsPerBeat: 25, jitterMs: 20, chordSpreadMs: 25, seed: 9 });
    const passes = finalsOf(run(song, played));
    expect(passes).toHaveLength(8);
    const t = followTotals(passes);
    expect(t.early + t.late).toBe(0);
    expect(t.hits).toBe(t.expected);
  });

  it('a clearly late note is marked late relative to the player\u2019s own tempo', () => {
    const played = synthPerformance(song, { tempoPct: 60, toMeasure: 5, seed: 2 }).map((n) => ({ ...n }));
    // bar 3, beat 3 (C5, right hand): half a beat late at 60 bpm
    const target = playableNotes(song, 'R').filter((n) => n.measure === 3)[2];
    const i = played.findIndex((n) => n.pitch === target.pitch && Math.abs(n.onMs - (1000 + target.onsetBeats * 1000)) < 1);
    played[i].onMs += 500;
    played.sort((a, b) => a.onMs - b.onMs);
    const passes = finalsOf(run(song, played));
    const bar3 = byBar(passes).get(3)![0];
    const n = bar3.notes.find((x) => x.scoreNoteId === target.id)!;
    expect(n.result).toBe('late');
    expect(n.timingMs).toBeGreaterThan(300);
    expect(followTotals(passes.filter((p) => p.measure !== 3)).late + followTotals(passes).early).toBe(0);
  });

  it('one hand: only that hand\u2019s notes are expected', () => {
    const played = synthPerformance(song, { hands: 'R', toMeasure: 6, seed: 4 });
    const passes = finalsOf(run(song, played, { hands: 'R' }));
    expect(passes.map((p) => p.measure)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const p of passes) {
      expect(p.expected).toBe(4);
      expect(p.hits).toBe(4);
    }
    // the same right-hand playing with "both" expects the left hand too
    const both = finalsOf(run(song, played));
    expect(followTotals(both).missed).toBeGreaterThan(0);
  });

  it('left hand alone with the hands setting', () => {
    const played = synthPerformance(song, { hands: 'L', toMeasure: 7, seed: 4 });
    const passes = finalsOf(run(song, played, { hands: 'L' }));
    expect(passes.length).toBeGreaterThanOrEqual(6);
    for (const p of passes) expect(p.hits).toBe(p.expected);
  });

  it('starting in the middle of the piece places the first bars retroactively', () => {
    const played = synthPerformance(song, { fromMeasure: 4, toMeasure: 7, seed: 8 });
    const passes = finalsOf(run(song, played));
    expect(passes.map((p) => p.measure)).toEqual([4, 5, 6, 7]);
    for (const p of passes) expect(p.hits).toBe(p.expected);
  });

  it('a single wrong position report from the tracker does not split the bar', () => {
    const played = synthPerformance(song, { toMeasure: 6, seed: 11 });
    const index = buildIndex([song]);
    const tracker = createTracker(index, { songId: song.id });
    let k = 0;
    const track = (n: PlayedNote): TrackInfo => {
      const r = tracker.onNote(n);
      k++;
      // the 20th note: the tracker briefly claims bar 7
      return k === 20 ? { ...r, beat: 24, measure: 7 } : r;
    };
    const passes = finalsOf(run(song, played, { track }));
    expect(passes.map((p) => p.measure)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const p of passes) expect(p.hits).toBe(p.expected);
  });

  describe('repeated passages (Ode to Joy: bars 1-3 = 5-7 = 13-15)', () => {
    const entry = loadCatalogEntries().find((e) => e.id === 'ode-to-joy')!;
    const ode = catalogEntryToSong(entry);

    it('playing from bar 1 scores bars 1-4, not a later copy', () => {
      const played = synthPerformance(ode, { hands: 'R', toMeasure: 4, seed: 3 });
      const passes = finalsOf(run(ode, played, { hands: 'R' }));
      expect(passes.map((p) => p.measure)).toEqual([1, 2, 3, 4]);
      for (const p of passes) expect(p.hits).toBe(p.expected);
    });

    it('playing bars 5-9 lands on bars 5-9 once bar 8 tells them apart', () => {
      const played = synthPerformance(ode, { hands: 'R', fromMeasure: 5, toMeasure: 9, seed: 3 });
      const passes = finalsOf(run(ode, played, { hands: 'R' }));
      expect(passes.map((p) => p.measure)).toEqual([5, 6, 7, 8, 9]);
      for (const p of passes) expect(p.hits).toBe(p.expected);
    });

    it('playing straight through 1-8 continues into bar 5 (not back to bar 1)', () => {
      const played = synthPerformance(ode, { hands: 'R', toMeasure: 8, seed: 6 });
      const passes = finalsOf(run(ode, played, { hands: 'R' }));
      expect(passes.map((p) => p.measure)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      for (const p of passes) expect(p.hits).toBe(p.expected);
    });

    it('a wrong note and a jump back to bar 1', () => {
      const a = synthPerformance(ode, { hands: 'R', toMeasure: 3, seed: 3 }).map((n) => ({ ...n }));
      a[5].pitch = 62 + 5; // bar 2, 2nd note F4 -> G#4... any wrong pitch
      const end = a[a.length - 1].onMs + 800;
      const b = synthPerformance(ode, { hands: 'R', toMeasure: 2, startMs: end, seed: 4 });
      const f = createFollower(ode, { hands: 'R' });
      [...a, ...b].forEach((n, i) => f.onNote(n, i));
      f.finish();
      const passes = finalsOf(f);
      expect(passes.map((p) => p.measure)).toEqual([1, 2, 3, 1, 2]);
      expect(kinds(passes[1])).toEqual({ correct: 3, wrong: 1 });
      expect(passes[3].hits).toBe(4);
      expect(passes[4].hits).toBe(4);
    });
  });
});
