// Follow mode's shown position (cursor / "Bar" counter) and the "You're playing bar N" tracker must not move
// to another bar on a single note that does not support the move, must not flip between two places, and
// must still follow the player on into the next bar at once and to a jump within a few chords.
import { describe, expect, it, vi } from 'vitest';
import { songFromText } from '../core/music';
import type { HandsSetting, Song } from '../core/types';
import { buildIndex } from '../detect/index';
import { createTracker, JUMP_CONFIRM_EVENTS } from '../detect/tracker';
import { catalogEntryToSong, loadCatalogEntries } from '../library/catalog';
import { CHORD_MS, createFollower } from './follow';
import { copyClasses, evaluateStickiness, formatStickiness, notesToFollow, perform, perturb, runSticky, type Perturb, type TruthNote } from './stickyEval';

// These play whole pieces many times over: about 5 s each on a slow machine.
vi.setConfig({ testTimeout: 30_000 });

const song: Song = songFromText({
  id: 'follow-test',
  bpm: 100,
  right: 'C4:1 D4:1 E4:1 F4:1 | G4:1 A4:1 G4:1 F4:1 | E4:1 G4:1 C5:1 B4:1 | A4:1 F4:1 D4:1 B3:1 | C4:1 E4:1 G4:1 E4:1 | F4:1 A4:1 C5:1 A4:1 | G4:1 B4:1 D5:1 B4:1 | C5:4',
  left: 'C3:2 G3:2 | E3:2 C3:2 | A2:2 E3:2 | F2:2 G2:2 | C3:2 E3:2 | F3:2 A2:2 | G2:2 D3:2 | C3:4',
});
const cat = (id: string) => catalogEntryToSong(loadCatalogEntries().find((e) => e.id === id)!);
const ode = cat('ode-to-joy');
const minuet = cat('minuet-in-g');

/** Realistic two-hand playing: chord spreads of 20-60 ms, timing noise and rubato. */
const real = (s: Song, ranges: [number, number][], hands: HandsSetting = 'both', seed = 1) =>
  perform(s, { hands, ranges, chordSpreadMs: [20, 60], jitterMs: 15, rubato: 0.2, seed });
const noteIn = (p: TruthNote[], bar: number, k: 'middle' | 'first' | 'last' = 'middle') => {
  const idx = p.map((n, i) => (n.bar === bar ? i : -1)).filter((i) => i >= 0);
  return k === 'first' ? idx[0] : k === 'last' ? idx[idx.length - 1] : idx[Math.floor(idx.length / 2)];
};
const changesNear = (xs: (number | undefined)[], from: number, to: number) => {
  const out: [number, number][] = [];
  for (let i = Math.max(1, from); i <= Math.min(xs.length - 1, to); i++) if (xs[i] !== undefined && xs[i - 1] !== undefined && xs[i] !== xs[i - 1]) out.push([xs[i - 1]!, xs[i]!]);
  return out;
};

describe('sticky follow position', () => {
  for (const [label, s, hands] of [['8-bar study, both hands', song, 'both'], ['Ode to Joy, right hand', ode, 'R'], ['Minuet in G, both hands', minuet, 'both']] as const) {
    describe(label, () => {
      const N = s.measures.length;
      const same = copyClasses(s, hands);
      for (const kind of ['wrong', 'extra', 'borrowed'] as const) {
        it(`one ${kind} note never moves the shown bar or the hint, and the bars are scored as without it`, () => {
          for (const seed of [1, 2]) {
            const clean = real(s, [[1, N]], hands, seed);
            const base = runSticky(s, clean, hands, same);
            for (let m = 2; m < N; m++) {
              for (const where of ['first', 'middle', 'last'] as const) {
                const p: Perturb = { kind, at: noteIn(clean, m, where) };
                const q = perturb(s, clean, [p], hands);
                const k = q.findIndex((n) => n.kind !== 'ok');
                const r = runSticky(s, q, hands, same, [k, k + 5]);
                const label = `${kind} in bar ${m} (${where}), seed ${seed}`;
                // the shown bar only ever moves to the bar the player is in (no premature move, no move back)
                expect(r.dispBad, `${label}: shown ${changesNear(r.disp, k, k + 5).join(' ')}`).toBe(0);
                expect(r.dispFlips, label).toBe(0);
                expect(r.trkFlips, `${label}: hint ${changesNear(r.trk, k, k + 5).join(' ')}`).toBe(0);
                // the same bars are scored (the extra / wrong note is counted, not moved elsewhere)
                expect(r.passBars, label).toEqual(base.passBars);
              }
            }
          }
        });
      }
    });
  }

  it('playing on moves the shown bar at the first note of the next bar (no lag)', () => {
    for (const [s, hands] of [[song, 'both'], [ode, 'R'], [minuet, 'both']] as const) {
      const p = real(s, [[1, s.measures.length]], hands, 3);
      const f = createFollower(s, { hands });
      let lagged = 0, total = 0;
      p.forEach((n, i) => {
        const pos = f.onNote(n, i).position;
        // the first note of each bar (after the first two bars, once locked on)
        if (n.bar > 2 && p[i - 1].bar !== n.bar) {
          total++;
          if (pos?.measure !== n.bar) lagged++;
        }
      });
      expect(lagged, s.id).toBe(0);
      expect(total).toBeGreaterThan(4);
    }
  });

  it('several wrong notes in a row do not move it either; the bar is still left when the player plays on', () => {
    const p = real(song, [[1, 8]], 'both', 4).map((n) => ({ ...n }));
    // bar 4: three wrong right-hand notes in a row (each a semitone off)
    const idx = p.map((n, i) => (n.bar === 4 && n.pitch >= 60 ? i : -1)).filter((i) => i >= 0).slice(0, 3);
    for (const i of idx) { p[i].pitch += 1; p[i].kind = 'wrong'; }
    const r = runSticky(song, p, 'both');
    expect(r.dispBad).toBe(0);
    expect(r.dispFlips).toBe(0);
    expect(r.disp.slice(idx[0], idx[2] + 1).every((m) => m === 4)).toBe(true);
    expect(r.disp[r.disp.length - 1]).toBe(8);
  });

  it(`a jump back is followed after ${JUMP_CONFIRM_EVENTS} matching chords, without flipping back`, () => {
    for (const [s, hands, k, j] of [[song, 'both', 6, 2], [song, 'both', 8, 3], [ode, 'R', 12, 9], [ode, 'R', 8, 2], [minuet, 'both', 8, 3], [minuet, 'both', 16, 11]] as const) {
      const same = copyClasses(s, hands);
      const p = real(s, [[1, k], [j, s.measures.length]], hands, 2);
      const r = runSticky(s, p, hands, same);
      const first = p.findIndex((n, i) => i > 0 && n.bar < p[i - 1].bar);
      const notes = notesToFollow(r.disp, p, first, same);
      expect(notes, `${s.id} ${k}->${j}`).toBeGreaterThan(0);
      // played chords (notes within CHORD_MS) from the jump until the shown bar is right
      let chords = 0;
      for (let i = first; i < first + notes; i++) if (i === first || p[i].onMs - p[i - 1].onMs > CHORD_MS) chords++;
      expect(chords, `${s.id} ${k}->${j}: ${notes} notes`).toBeLessThanOrEqual(JUMP_CONFIRM_EVENTS + 1);
      if (hands !== 'both') expect(notes, `${s.id} ${k}->${j}`).toBeLessThanOrEqual(5);
      // after it followed, it stays (no flip back to the old place)
      const at = first + notes - 1;
      expect(r.disp.slice(at).every((m, q) => same(m!) === same(p[at + q].bar) || m === p[at + q - 1]?.bar), `${s.id} ${k}->${j}`).toBe(true);
    }
  });

  it('the "You\u2019re playing bar N" tracker is not moved by an extra note (the raw best place was)', () => {
    const idx = buildIndex([ode]);
    let rawMoved = 0;
    for (const seed of [1, 2, 3]) {
      const clean = real(ode, [[1, 16]], 'both', seed);
      for (let m = 3; m < 16; m++) {
        const p = perturb(ode, clean, [{ kind: 'extra', at: noteIn(clean, m) }], 'both');
        const k = p.findIndex((n) => n.kind === 'extra');
        const sticky = createTracker(idx, { songId: ode.id });
        const raw = createTracker(idx, { songId: ode.id, stickyReport: false });
        const sm: (number | undefined)[] = [], rm: (number | undefined)[] = [];
        for (const n of p) { sm.push(sticky.onNote(n).measure); rm.push(raw.onNote(n).measure); }
        if (rm[k] !== p[k].bar) rawMoved++;
        // the hint stays in the bar (until the player really moves on)
        for (let i = k; i < k + 3 && p[i].bar === m; i++) expect(sm[i], `seed ${seed} bar ${m} note ${i}`).toBe(m);
      }
    }
    expect(rawMoved).toBeGreaterThan(0); // (the raw best place did jump on some of these)
  });
});

describe('follow stickiness evaluation', () => {
  it('single wrong / extra / borrowed notes move neither the shown bar nor the hint; jumps are followed', () => {
    const r = evaluateStickiness([1]);
    console.log(formatStickiness(r));
    for (const k of ['clean', 'wrong', 'extra', 'borrowed']) {
      expect(r[k].dispBad, k).toBe(0);
      expect(r[k].dispFlips, k).toBe(0);
      expect(r[k].spurious, k).toBe(0);
      expect(r[k].trkFlips, k).toBeLessThanOrEqual(k === 'clean' ? 1 : 2); // (bar 2 while the tracker is still locking on)
    }
    const f = [...r.jumpBack.follow].sort((a, b) => a - b);
    expect(f.every((x) => x > 0)).toBe(true);
    expect(f[f.length >> 1]).toBeLessThanOrEqual(5);
    expect(r.jumpBack.dispFlips).toBeLessThanOrEqual(2);
  }, 60000);
});
