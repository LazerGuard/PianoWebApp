import { describe, expect, it } from 'vitest';
import { songFromText } from '../core/music';
import { synthPerformance } from '../core/testing/synth';
import type { HandsSetting, PlayedNote, Song } from '../core/types';
import { DEFAULT_NOISE, evaluateDetection, truthMeasures } from './evaluate';
import { buildIndex, groupPlayed, lookupCandidates } from './index';
import { createTracker, type TrackerResult } from './tracker';
import { fixtureSongs, randomSongs } from './testing/songs';

const index = buildIndex(fixtureSongs);
const song = (id: string) => fixtureSongs.find((s) => s.id === id)!;

/** Does the result point at (songId, bar ± tol), either directly or as an equally good alternative? */
const at = (r: TrackerResult, songId: string, measure: number, tol = 1) =>
  (r.songId === songId && Math.abs((r.measure ?? -99) - measure) <= tol) ||
  (r.ambiguousWith ?? []).some((c) => c.songId === songId && Math.abs(c.measure - measure) <= tol);

/** Play bars 1..fromEnd, pause, then restart at bar `to`; returns notes until the tracker follows (or -1). */
function jumpTrial(s: Song, hands: HandsSetting, fromEnd: number, to: number, seed: number, noisy = true) {
  const noise = noisy ? DEFAULT_NOISE : {};
  const tr = createTracker(index);
  const before = synthPerformance(s, { ...noise, hands, toMeasure: fromEnd, seed });
  let jumpsBefore = 0;
  for (const n of before) if (tr.onNote(n).jumped) jumpsBefore++;
  const startMs = before[before.length - 1].onMs + 700;
  const after = synthPerformance(s, { ...noise, hands, fromMeasure: to, seed: seed + 1, startMs });
  const truth = truthMeasures(s, after, hands, to, 100, startMs);
  let followedAt = -1;
  let jumped: TrackerResult['jumped'];
  for (let i = 0; i < Math.min(after.length, 14); i++) {
    const r = tr.onNote(after[i]);
    if (r.jumped) jumped = r.jumped;
    const ok = at(r, s.id, truth[i]);
    if (ok && followedAt < 0) followedAt = i + 1;
    if (!ok) followedAt = -1;
  }
  return { followedAt, jumped, jumpsBefore };
}

// Jumps to places that are not copies of other bars (repeats make the target genuinely ambiguous).
const JUMPS: [string, number, number][] = [
  ['abc', 7, 3], ['minuet', 7, 3], ['saints', 8, 6], ['jingle', 8, 5], ['london', 8, 3],
  ['lightly', 8, 3], ['auclair', 8, 5], ['ode', 12, 9], ['mary', 7, 3],
];

describe('index', () => {
  it('builds hand variants and finds a clean passage', () => {
    const twinkle = index.variants.filter((v) => v.songId === 'twinkle').map((v) => v.hands);
    expect(twinkle).toEqual(['both', 'R', 'L']);
    const played = synthPerformance(song('jingle'), { hands: 'R', fromMeasure: 5, toMeasure: 6 });
    const hits = lookupCandidates(index, groupPlayed(played));
    expect(index.variants[hits[0].variant].songId).toBe('jingle');
  });

  it('groups played chords within the window', () => {
    const notes: PlayedNote[] = [60, 64, 67].map((pitch, i) => ({ pitch, velocity: 64, onMs: 1000 + i * 15 }));
    notes.push({ pitch: 62, velocity: 64, onMs: 1300 });
    expect(groupPlayed(notes).map((e) => e.pitches)).toEqual([[67, 64, 60], [62]]);
  });
});

describe('detection on noisy performances', () => {
  it('names the right song and bar within 8 notes in at least 9 of 10 trials', () => {
    const r = evaluateDetection(index, { trials: 150, seed: 3, notes: 8 });
    console.log(`detect@8: hit ${r.hitRate.toFixed(3)} song ${r.songRate.toFixed(3)} bar±1 ${r.looseBarRate.toFixed(3)} stay ${r.stayRate.toFixed(3)} lock ${r.meanNotesToLock.toFixed(1)} notes, ${r.msPerNote.toFixed(3)} ms/note`);
    expect(r.hitRate).toBeGreaterThanOrEqual(0.9);
    expect(r.stayRate).toBeGreaterThanOrEqual(0.95);
  });

  for (const hands of ['L', 'R', 'both'] as const) {
    it(`works for hands=${hands}`, () => {
      const r = evaluateDetection(index, { trials: 60, seed: 17, hands: [hands] });
      expect(r.hitRate).toBeGreaterThanOrEqual(0.85);
    });
  }

  it('picks the song apart from one sharing its opening once they diverge', () => {
    // abc and twinkle share bars 1-2 in both hands
    const tr = createTracker(index);
    const played = synthPerformance(song('abc'), { hands: 'both', toMeasure: 4, jitterMs: 15 });
    const results = played.map((n) => tr.onNote(n));
    const inBar2 = results[played.findIndex((n) => n.onMs > 1000 + 6 * 600) - 1];
    expect([inBar2.songId, ...(inBar2.ambiguousWith ?? []).map((c) => c.songId)]).toEqual(expect.arrayContaining(['abc', 'twinkle']));
    const end = results[results.length - 1];
    expect(end.songId).toBe('abc');
    expect(end.measure).toBe(4);
  });

  it('reports the earlier of two identical passages and resolves when they diverge', () => {
    // twinkle bars 7-8 repeat bars 5-6; bar 9 differs from bar 7
    const tr = createTracker(index);
    const played = synthPerformance(song('twinkle'), { hands: 'R', fromMeasure: 7, toMeasure: 10 });
    const results = played.map((n) => tr.onNote(n));
    const inBar8 = results[6];
    expect(inBar8.songId).toBe('twinkle');
    expect(inBar8.measure).toBe(6);
    expect(inBar8.ambiguousWith?.some((c) => c.songId === 'twinkle' && c.measure === 8)).toBe(true);
    const end = results[results.length - 1];
    expect(end.measure).toBe(10);
    expect(end.jumped).toBeUndefined();
  });

  it('follows the player switching to another song', () => {
    const tr = createTracker(index);
    const a = synthPerformance(song('ode'), { ...DEFAULT_NOISE, hands: 'R', toMeasure: 6, seed: 4 });
    const b = synthPerformance(song('saints'), { ...DEFAULT_NOISE, hands: 'R', fromMeasure: 5, seed: 5, startMs: a[a.length - 1].onMs + 1500 });
    for (const n of a) tr.onNote(n);
    expect(tr.result.songId).toBe('ode');
    const after = b.map((n) => tr.onNote(n));
    expect(after.slice(8).every((r) => r.songId === 'saints')).toBe(true);
  });
});

describe('position tracking', () => {
  it('follows a jump back within 5 notes (clean, one hand)', () => {
    let within5 = 0, n = 0, reported = 0;
    for (const hands of ['R', 'L'] as const) {
      for (const [id, end, to] of JUMPS) {
        const r = jumpTrial(song(id), hands, end, to, 1, false);
        const label = `${id} ${hands} ${end}->${to}`;
        n++;
        if (r.followedAt > 0 && r.followedAt <= 5) within5++;
        // a few targets start like the bar after the old place, which holds the tracker a little longer
        expect(r.followedAt, label).toBeGreaterThan(0);
        expect(r.followedAt, label).toBeLessThanOrEqual(8);
        if (r.jumped) reported++;
        expect(r.jumpsBefore, label).toBe(0);
      }
    }
    expect(within5 / n).toBeGreaterThanOrEqual(0.85);
    // (a jump of one or two chords back counts as a correction, not a SessionJump)
    expect(reported).toBeGreaterThanOrEqual(n - 2);
  });

  it('follows noisy jumps back within 5 notes (two hands: 8 notes) in most trials', () => {
    // The reported place only moves elsewhere after JUMP_CONFIRM_EVENTS played chords matched there; with
    // two hands a chord is two notes, so those trials get up to 8 notes (about 4 chords).
    let ok = 0, n = 0, within5 = 0;
    for (const hands of ['R', 'L', 'both'] as const) {
      for (let t = 0; t < 27; t++) {
        const [id, end, to] = JUMPS[t % JUMPS.length];
        const r = jumpTrial(song(id), hands, end, to, 100 + t);
        n++;
        if (r.followedAt > 0 && r.followedAt <= 5) within5++;
        if (r.followedAt > 0 && r.followedAt <= (hands === 'both' ? 8 : 5)) ok++;
      }
    }
    console.log(`jump followed within 5 notes (two hands 8): ${ok}/${n} (${within5} within 5 notes)`);
    expect(ok / n).toBeGreaterThanOrEqual(0.85);
  });

  it('is not moved by single wrong notes', () => {
    for (const s of fixtureSongs) {
      for (const hands of ['R', 'L', 'both'] as const) {
        const played = synthPerformance(s, { jitterMs: 30, hands, seed: 3 });
        const truth = truthMeasures(s, played, hands, 1, 100);
        const tr = createTracker(index);
        for (let i = 0; i < played.length; i++) {
          const wrong = i >= 10 && i % 9 === 0; // a wrong note every 9 notes
          const r = tr.onNote(wrong ? { ...played[i], pitch: played[i].pitch + (i % 2 ? 2 : -1) } : played[i]);
          if (i >= 10) {
            expect(r.jumped, `${s.id} ${hands} note ${i}`).toBeUndefined();
            expect(at(r, s.id, truth[i]), `${s.id} ${hands} note ${i}: ${r.songId}@${r.measure} want ${truth[i]}`).toBe(true);
          }
        }
      }
    }
  });

  it('tracks position only within a known song', () => {
    const tr = createTracker(index, { songId: 'lightly' });
    const s = song('lightly');
    const a = synthPerformance(s, { hands: 'both', toMeasure: 8 });
    for (const n of a) expect(tr.onNote(n).songId ?? 'lightly').toBe('lightly');
    expect(tr.result.measure).toBe(8);
    const startMs = a[a.length - 1].onMs + 800;
    const b = synthPerformance(s, { hands: 'both', fromMeasure: 3, startMs });
    const results = b.slice(0, 8).map((n) => tr.onNote(n));
    expect(results.some((r) => r.jumped?.toMeasure === 3)).toBe(true);
    expect(results[results.length - 1].measure).toBe(4);
    // other songs are never reported
    const other = synthPerformance(song('ode'), { hands: 'R', startMs: startMs + 10000 });
    for (const n of other) expect([undefined, 'lightly']).toContain(tr.onNote(n).songId);
  });

  it('can be reset and restricted at run time', () => {
    const tr = createTracker(index);
    for (const n of synthPerformance(song('mary'), { hands: 'R', toMeasure: 3 })) tr.onNote(n);
    expect(tr.result.songId).toBe('mary');
    tr.reset();
    expect(tr.result.status).toBe('listening');
    tr.setSong('mary', 'R');
    const r = synthPerformance(song('mary'), { hands: 'R', fromMeasure: 5, toMeasure: 6 }).map((n) => tr.onNote(n));
    expect(r[r.length - 1]).toMatchObject({ songId: 'mary', hands: 'R', measure: 6 });
    expect(() => tr.setSong('nope')).toThrow();
  });
});

describe('performance budgets', () => {
  // Wall-clock limits: take the best of several runs so a busy machine does not fail them.
  const RUNS = 5;
  const TIMEOUT = 60_000;
  /** Repeat `run` until its time is within `limit` (at most RUNS times); returns the best time. */
  const bestOf = (limit: number, run: () => number) => {
    let best = Infinity;
    for (let i = 0; i < RUNS && best >= limit; i++) best = Math.min(best, run());
    return best;
  };
  const big = [...fixtureSongs, ...randomSongs(190, 500)];

  it('builds an index of 200 songs x 500 notes in under 200 ms', () => {
    buildIndex(big); // warm up the JIT
    let idx = index;
    const ms = bestOf(200, () => {
      const t0 = performance.now();
      idx = buildIndex(big);
      return performance.now() - t0;
    });
    console.log(`index build: ${ms.toFixed(1)} ms for ${big.length} songs, ${idx.variants.length} variants, ${idx.postings.size} keys`);
    expect(big.slice(fixtureSongs.length).every((s) => s.notes.length >= 500)).toBe(true);
    expect(ms).toBeLessThan(200);
  }, TIMEOUT);

  it('handles each note in under 5 ms with 200 songs, and still detects', () => {
    const idx = buildIndex(big);
    const evaluate = () => evaluateDetection(idx, { trials: 90, seed: 5, songIds: fixtureSongs.map((s) => s.id) });
    let r!: ReturnType<typeof evaluate>;
    const msPerNote = bestOf(5, () => (r = evaluate()).msPerNote);
    console.log(`200 songs: hit ${r.hitRate.toFixed(3)} song ${r.songRate.toFixed(3)} stay ${r.stayRate.toFixed(3)}; ${r.msPerNote.toFixed(3)} ms/note avg, ${r.maxMsPerNote.toFixed(2)} ms max`);
    expect(msPerNote).toBeLessThan(5);
    expect(r.hitRate).toBeGreaterThanOrEqual(0.8);
  }, TIMEOUT);

  it('keeps per-note time low for a long performance in a random song', () => {
    const idx = buildIndex(big);
    const s = big[150];
    const played = synthPerformance(s, { ...DEFAULT_NOISE, hands: 'both', seed: 2 });
    let tr = createTracker(idx);
    let max = 0;
    const p95 = bestOf(5, () => {
      tr = createTracker(idx);
      const times: number[] = [];
      for (const n of played) {
        const t0 = performance.now();
        tr.onNote(n);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      max = times[times.length - 1];
      return times[Math.floor(times.length * 0.95)];
    });
    console.log(`long run: ${played.length} notes, best p95 ${p95.toFixed(2)} ms, max ${max.toFixed(2)} ms`);
    expect(p95).toBeLessThan(5);
    expect(tr.result.songId).toBe(s.id);
  }, TIMEOUT);
});

describe('fixtures', () => {
  it('have consistent bar lengths in both hands', () => {
    for (const s of fixtureSongs) {
      const ends = { L: 0, R: 0 };
      for (const n of s.notes) ends[n.hand] = Math.max(ends[n.hand], n.onsetBeats + n.durationBeats);
      const barBeats = (s.timeSig[0] * 4) / s.timeSig[1];
      expect(ends.L, s.id).toBe(s.measures.length * barBeats);
      expect(ends.R, s.id).toBe(s.measures.length * barBeats);
    }
    expect(songFromText({ right: 'C4:4' }).measures).toHaveLength(1);
  });
});
