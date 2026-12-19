// Offline evaluation of how "sticky" Follow mode's position is: how often the displayed bar (the
// follower's position, shown as the cursor and the "Bar" counter), the raw tracker and the bar
// assignment of the scoring change after a single note that does not support the change.
// Performances are generated with a ground-truth bar per note, realistic chord spreads, rubato and
// single perturbations (wrong / extra note, a note borrowed from another bar).
import { beatsToMs, playableNotes, songFromText } from '../core/music';
import { rng } from '../core/testing/synth';
import type { HandsSetting, PlayedNote, Song } from '../core/types';
import { buildIndex } from '../detect/index';
import { catalogEntryToSong, loadCatalogEntries } from '../library/catalog';
import { createTracker } from '../detect/tracker';
import { createFollower } from './follow';

export type TruthNote = PlayedNote & { bar: number; kind: 'ok' | 'wrong' | 'extra' | 'borrowed' };

export type PerfOptions = {
  hands?: HandsSetting;
  /** Bar ranges played one after the other (a new range after a short pause = a jump). */
  ranges: [number, number][];
  tempoPct?: number;
  chordSpreadMs?: [number, number]; // spread of a chord's notes (min, max)
  jitterMs?: number;
  rubato?: number; // amplitude of a slow tempo wave (0.2 = ±20 %)
  pauseMs?: number; // pause before each range after the first
  seed?: number;
};

/** Plays the bar ranges with a truth bar per note. */
export function perform(song: Song, o: PerfOptions): TruthNote[] {
  const r = rng(o.seed ?? 1);
  const bpm = (song.tempoBpm * (o.tempoPct ?? 100)) / 100;
  const [s0, s1] = o.chordSpreadMs ?? [20, 60];
  const out: TruthNote[] = [];
  let t = 1000;
  o.ranges.forEach(([a, b], ri) => {
    if (ri > 0) t += o.pauseMs ?? 600;
    const notes = playableNotes(song, o.hands ?? 'both').filter((n) => n.measure >= a && n.measure <= b);
    if (!notes.length) return;
    let beat = notes[0].onsetBeats;
    let tb = t;
    let k = 0;
    while (k < notes.length) {
      const on = notes[k].onsetBeats;
      const chord = notes.filter((n) => Math.abs(n.onsetBeats - on) < 0.01);
      const wave = 1 + (o.rubato ?? 0) * Math.sin(on * 0.7 + (o.seed ?? 1));
      tb += beatsToMs(on - beat, bpm) * wave;
      beat = on;
      const spread = s0 + r.next() * (s1 - s0);
      const order = [...chord].sort(() => r.next() - 0.5);
      order.forEach((n, i) => {
        const onMs = tb + r.gauss() * (o.jitterMs ?? 10) + (order.length > 1 ? (i / (order.length - 1)) * spread : 0);
        out.push({ pitch: n.pitch, velocity: 64, onMs, offMs: onMs + 300, bar: n.measure, kind: 'ok' });
      });
      k += chord.length;
    }
    const last = notes[notes.length - 1];
    t = tb + beatsToMs(last.durationBeats, bpm);
  });
  return out.sort((x, y) => x.onMs - y.onMs);
}

export type Perturb = { kind: 'wrong' | 'extra' | 'borrowed'; at: number; pitch?: number };

/** Applies single-note perturbations at played-note indices (wrong: pitch replaced; extra: a note inserted 120 ms after). */
export function perturb(song: Song, notes: TruthNote[], ps: Perturb[], hands: HandsSetting = 'both'): TruthNote[] {
  const out = notes.map((n) => ({ ...n }));
  const extras: TruthNote[] = [];
  for (const p of ps) {
    const n = out[p.at];
    if (p.kind === 'wrong') { n.pitch = p.pitch ?? n.pitch + 1; n.kind = 'wrong'; }
    else if (p.kind === 'borrowed') {
      // a pitch that occurs in a non-adjacent bar but not in this bar or its neighbours
      const near = new Set(playableNotes(song, hands).filter((x) => Math.abs(x.measure - n.bar) <= 1).map((x) => x.pitch));
      const far = playableNotes(song, hands).filter((x) => Math.abs(x.measure - n.bar) >= 2 && !near.has(x.pitch));
      n.pitch = p.pitch ?? (far.length ? far[(p.at * 7) % far.length].pitch : n.pitch + 1);
      n.kind = 'borrowed';
    } else {
      const next = out[p.at + 1];
      const onMs = next ? Math.min(n.onMs + 120, (n.onMs + next.onMs) / 2) : n.onMs + 120;
      extras.push({ pitch: p.pitch ?? n.pitch + 3, velocity: 50, onMs, offMs: onMs + 150, bar: n.bar, kind: 'extra' });
    }
  }
  return [...out, ...extras].sort((a, b) => a.onMs - b.onMs);
}

export type StickyStats = {
  notes: number;
  /** Displayed bar (follower position) changes, and those to a bar other than the truth bar of the note just played. */
  dispChanges: number;
  dispBad: number;
  /** Changes that come back to the previous bar within 4 notes (flip-flops). */
  dispFlips: number;
  trkChanges: number;
  trkBad: number;
  trkFlips: number;
  /** Final passes of bars that were not played, and extra passes (a played bar split into several). */
  spuriousPasses: number;
  /** Bars per final pass, in scoring order. */
  passBars: number[];
  /** Per note: displayed bar and tracker bar. */
  disp: (number | undefined)[];
  trk: (number | undefined)[];
};

/** Feeds a performance to a follower (and logs its internal tracker). `same` maps a bar to its copy class (repeats). */
export function runSticky(song: Song, notes: TruthNote[], hands: HandsSetting = 'both', same: (bar: number) => number = (b) => b, window?: [number, number]): StickyStats {
  // the follower makes its own (raw) tracker; a second, default tracker is what the "You're playing bar N" hint shows
  const idx = buildIndex([song]);
  const hint = createTracker(idx, { songId: song.id, hands: hands === 'both' ? undefined : hands });
  const trk: (number | undefined)[] = [];
  const f = createFollower(song, { hands });
  const feed = (n: PlayedNote) => {
    const r = hint.onNote(n);
    trk.push(r.status === 'tracking' ? r.measure : undefined);
  };
  const disp: (number | undefined)[] = [];
  notes.forEach((n, i) => {
    feed(n);
    disp.push(f.onNote(n, i).position?.measure);
  });
  f.finish();
  const count = (xs: (number | undefined)[]) => {
    let changes = 0, bad = 0, flips = 0;
    for (let i = 1; i < xs.length; i++) {
      const a = xs[i - 1], b = xs[i];
      if (a === undefined || b === undefined || a === b) continue;
      if (window && (i < window[0] || i > window[1])) continue;
      changes++;
      // the note that caused the change (or one of its chord: the truth bar of the notes around it)
      const near = [notes[i - 1], notes[i], notes[i + 1]].filter(Boolean).filter((x) => x.kind === 'ok').map((x) => same(x.bar));
      if (!near.includes(same(b))) bad++;
      for (let j = i + 1; j < Math.min(xs.length, i + 5); j++) if (xs[j] === a) { flips++; break; }
    }
    return { changes, bad, flips };
  };
  const d = count(disp), t = count(trk);
  const played = new Map<number, number>();
  // times each bar was played: runs of the truth bar sequence
  let prevBar: number | undefined;
  for (const n of notes) {
    if (n.kind !== 'ok') continue;
    if (n.bar !== prevBar) played.set(n.bar, (played.get(n.bar) ?? 0) + 1);
    prevBar = n.bar;
  }
  const passBars = f.state.passes.filter((p) => p.final).map((p) => p.measure);
  const got = new Map<number, number>();
  for (const b of passBars) got.set(b, (got.get(b) ?? 0) + 1);
  // compare per copy class (repeats can legitimately land on the other copy)
  const cls = new Map<number, { want: number; have: number }>();
  for (const [b, c] of played) { const k = cls.get(same(b)) ?? { want: 0, have: 0 }; k.want += c; cls.set(same(b), k); }
  for (const [b, c] of got) { const k = cls.get(same(b)) ?? { want: 0, have: 0 }; k.have += c; cls.set(same(b), k); }
  let spurious = 0;
  for (const k of cls.values()) spurious += Math.max(0, k.have - k.want);
  return { notes: notes.length, dispChanges: d.changes, dispBad: d.bad, dispFlips: d.flips, trkChanges: t.changes, trkBad: t.bad, trkFlips: t.flips, spuriousPasses: spurious, passBars, disp, trk };
}

/** Notes from `from` until the display shows the truth bar (per note, mapped by `same`) for 3 notes in a row (-1: never). */
export function notesToFollow(disp: (number | undefined)[], notes: TruthNote[], from: number, same: (bar: number) => number = (b) => b): number {
  for (let i = from; i < disp.length; i++) {
    let ok = true;
    for (let j = i; j < Math.min(disp.length, i + 3); j++) if (disp[j] === undefined || same(disp[j]!) !== same(notes[j].bar)) { ok = false; break; }
    if (ok) return i - from + 1;
  }
  return -1;
}

const testSong: Song = songFromText({
  id: 'follow-test',
  bpm: 100,
  right: 'C4:1 D4:1 E4:1 F4:1 | G4:1 A4:1 G4:1 F4:1 | E4:1 G4:1 C5:1 B4:1 | A4:1 F4:1 D4:1 B3:1 | C4:1 E4:1 G4:1 E4:1 | F4:1 A4:1 C5:1 A4:1 | G4:1 B4:1 D5:1 B4:1 | C5:4',
  left: 'C3:2 G3:2 | E3:2 C3:2 | A2:2 E3:2 | F2:2 G2:2 | C3:2 E3:2 | F3:2 A2:2 | G2:2 D3:2 | C3:4',
});
const cat = (id: string) => catalogEntryToSong(loadCatalogEntries().find((e) => e.id === id)!);

/** Copy classes: bars with identical content (for the hands) are the same music. */
export function copyClasses(song: Song, hands: HandsSetting): (bar: number) => number {
  const key = new Map<number, string>();
  for (const m of song.measures) {
    const ns = playableNotes(song, hands).filter((n) => n.measure === m.index).map((n) => `${n.pitch}@${(n.onsetBeats - m.startBeats).toFixed(2)}`);
    key.set(m.index, ns.sort().join(','));
  }
  const first = new Map<string, number>();
  for (const [b, k] of key) if (!first.has(k)) first.set(k, b);
  return (b) => first.get(key.get(b) ?? '') ?? b;
}

export type StickyCase = { song: Song; hands: HandsSetting };
export const STICKY_CASES: StickyCase[] = [
  { song: testSong, hands: 'both' },
  { song: cat('ode-to-joy'), hands: 'R' },
  { song: cat('ode-to-joy'), hands: 'both' },
  { song: cat('minuet-in-g'), hands: 'both' },
  { song: cat('lightly-row'), hands: 'both' },
  { song: cat('fur-elise-theme'), hands: 'R' },
  { song: cat('twinkle-twinkle-little-star'), hands: 'both' },
  { song: cat('jingle-bells-chorus'), hands: 'both' },
];

export type StickyAgg = { runs: number; notes: number; dispChanges: number; dispBad: number; dispFlips: number; trkBad: number; trkFlips: number; spurious: number; follow: number[]; trkFollow: number[] };
const agg = (): StickyAgg => ({ runs: 0, notes: 0, dispChanges: 0, dispBad: 0, dispFlips: 0, trkBad: 0, trkFlips: 0, spurious: 0, follow: [], trkFollow: [] });
const add = (a: StickyAgg, s: StickyStats) => {
  a.runs++; a.notes += s.notes; a.dispChanges += s.dispChanges; a.dispBad += s.dispBad; a.dispFlips += s.dispFlips;
  a.trkBad += s.trkBad; a.trkFlips += s.trkFlips; a.spurious += s.spuriousPasses;
};

/** Runs every scenario; returns aggregated stats per scenario. */
export function evaluateStickiness(seeds = [1, 2, 3]): Record<string, StickyAgg> {
  const out: Record<string, StickyAgg> = { clean: agg(), wrong: agg(), extra: agg(), borrowed: agg(), jumpBack: agg() };
  for (const { song, hands } of STICKY_CASES) {
    const same = copyClasses(song, hands);
    const N = song.measures.length;
    for (const seed of seeds) {
      const base = { hands, chordSpreadMs: [20, 60] as [number, number], jitterMs: 15, rubato: 0.2, seed };
      const clean = perform(song, { ...base, ranges: [[1, N]] });
      add(out.clean, runSticky(song, clean, hands, same));
      for (let m = 2; m < N; m++) {
        const idx = clean.map((n, i) => (n.bar === m ? i : -1)).filter((i) => i >= 0);
        if (idx.length < 2) continue;
        const at = idx[Math.floor(idx.length / 2)];
        for (const kind of ['wrong', 'extra', 'borrowed'] as const) {
          const p: Perturb = { kind, at };
          // only changes from the perturbed note until 5 notes later count (the rest is the same as the clean run)
          const q = perturb(song, clean, [p], hands);
          const k = q.findIndex((n) => n.kind !== 'ok');
          add(out[kind], runSticky(song, q, hands, same, [k, k + 5]));
        }
      }
      // jump back: play 1..k, then from j on
      for (const [k, j] of [[Math.min(N, 6), 2], [Math.min(N, 8), 3], [N, Math.max(1, N - 5)]]) {
        if (j >= k) continue;
        const p = perform(song, { ...base, ranges: [[1, k], [j, N]] });
        const s = runSticky(song, p, hands, same);
        add(out.jumpBack, s);
        // index of the first note of the second range
        let first = -1;
        let maxBar = 0;
        p.forEach((n, i) => { if (first < 0 && n.bar < maxBar - 0) first = i; maxBar = Math.max(maxBar, n.bar); });
        if (first >= 0) {
          out.jumpBack.follow.push(notesToFollow(s.disp, p, first, same));
          out.jumpBack.trkFollow.push(notesToFollow(s.trk, p, first, same));
        }
      }
    }
  }
  return out;
}

export function formatStickiness(r: Record<string, StickyAgg>): string {
  const lines = ['scenario   runs notes dispChg dispBad dispFlip trkBad trkFlip spurious follow notes after a jump (median/max)'];
  for (const [k, a] of Object.entries(r)) {
    const fmt = (xs: number[]) => {
      const f = [...xs].sort((x, y) => x - y);
      return f.length ? `${f[f.length >> 1]}/${Math.max(...f)} mean ${(f.filter((x) => x > 0).reduce((a, b) => a + b, 0) / Math.max(1, f.filter((x) => x > 0).length)).toFixed(1)} (fail ${f.filter((x) => x < 0).length})` : '';
    };
    const fs = a.follow.length ? `disp ${fmt(a.follow)}; trk ${fmt(a.trkFollow)}` : '';
    lines.push(`${k.padEnd(10)} ${String(a.runs).padStart(4)} ${String(a.notes).padStart(5)} ${String(a.dispChanges).padStart(7)} ${String(a.dispBad).padStart(7)} ${String(a.dispFlips).padStart(8)} ${String(a.trkBad).padStart(6)} ${String(a.trkFlips).padStart(7)} ${String(a.spurious).padStart(8)} ${fs}`);
  }
  return lines.join('\n');
}
