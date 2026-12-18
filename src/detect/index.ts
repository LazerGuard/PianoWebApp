// Song index for auto-detection (phase 4).
// Each song is collapsed into chord events (pitch sets) per hand variant (both, R, L), and
// overlapping n-grams (default 3 events) of the events' top pitches are put in an inverted index,
// plus n-grams of their lowest pitches (the bass) wherever the n-gram contains a chord. Top and
// bottom pitches are stable under voicing, rolling and most extra/missing inner chord tones; the
// query side adds skip-one-event and second-highest-pitch alternatives to absorb the rest. No
// transposition: MIDI gives exact pitches. Optional pair keys (maxGap > 0) add recall at a cost.
import { groupChords, playableNotes } from '../core/music';
import type { HandsSetting, PlayedNote, Song } from '../core/types';

/** Pitch sets are 96-bit masks over MIDI 16..111, stored as three 32-bit words. */
export const PITCH_BASE = 16;
export function pitchBit(pitch: number): number {
  return Math.max(0, Math.min(95, Math.round(pitch) - PITCH_BASE));
}

export function popcount(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

/** One hand variant of one song, as chord events. */
export type Variant = {
  id: number; // index into DetectIndex.variants
  songIdx: number;
  songId: string;
  hands: HandsSetting;
  n: number; // number of events
  m0: Int32Array; m1: Int32Array; m2: Int32Array; cnt: Uint8Array; // event pitch-set masks
  u0: Int32Array; u1: Int32Array; u2: Int32Array; ucnt: Uint8Array; // event j-1 ∪ j (for "merged chord" alignment)
  top: Uint8Array; // highest pitch of each event
  bot: Uint8Array; // lowest pitch of each event
  beat: Float64Array; // onset in beats
  measure: Int32Array; // 1-based bar of each event
  noteIds: string[][]; // score note ids in each event
};

export type DetectIndex = {
  songs: Song[];
  songIdx: Map<string, number>;
  variants: Variant[];
  variantsBySong: number[][]; // songIdx -> variant ids
  n: number; // n-gram length (0 = no n-grams)
  maxGap: number; // pair keys link events up to this far apart (0 = no pairs)
  postings: Map<number, number[]>; // key -> packed (variantId * 65536 + first event)
  buildMs: number;
};

export type IndexOptions = { ngram?: number; maxGap?: number };

const PAIR_BASE = 1 << 22;
const BOTTOM_BASE = 1 << 23; // n-grams of the lowest pitches (bass line), only where some event is a chord
const ngramKey = (tops: ArrayLike<number>, s: number, n: number) => {
  let k = 0;
  for (let i = 0; i < n; i++) k = k * 128 + (tops[s + i] & 127);
  return k;
};
const pairKey = (gap: number, p1: number, p2: number) => PAIR_BASE + gap * 16384 + (p1 & 127) * 128 + (p2 & 127);

function buildVariant(song: Song, songIdx: number, hands: HandsSetting, id: number): Variant | undefined {
  const chords = groupChords(playableNotes(song, hands));
  const n = chords.length;
  if (!n) return undefined;
  const v: Variant = {
    id, songIdx, songId: song.id, hands, n,
    m0: new Int32Array(n), m1: new Int32Array(n), m2: new Int32Array(n), cnt: new Uint8Array(n),
    u0: new Int32Array(n), u1: new Int32Array(n), u2: new Int32Array(n), ucnt: new Uint8Array(n),
    top: new Uint8Array(n), bot: new Uint8Array(n), beat: new Float64Array(n), measure: new Int32Array(n), noteIds: [],
  };
  for (let j = 0; j < n; j++) {
    const c = chords[j];
    let a = 0, b = 0, d = 0, top = 0, bot = 127;
    for (const note of c) {
      const bit = pitchBit(note.pitch);
      if (bit < 32) a |= 1 << bit; else if (bit < 64) b |= 1 << (bit - 32); else d |= 1 << (bit - 64);
      if (note.pitch > top) top = note.pitch;
      if (note.pitch < bot) bot = note.pitch;
    }
    v.m0[j] = a; v.m1[j] = b; v.m2[j] = d;
    v.cnt[j] = popcount(a) + popcount(b) + popcount(d);
    v.top[j] = Math.min(127, top);
    v.bot[j] = Math.max(0, bot);
    v.beat[j] = c[0].onsetBeats;
    v.measure[j] = Math.min(...c.map((x) => x.measure));
    v.noteIds.push(c.map((x) => x.id));
    if (j > 0) {
      v.u0[j] = a | v.m0[j - 1]; v.u1[j] = b | v.m1[j - 1]; v.u2[j] = d | v.m2[j - 1];
      v.ucnt[j] = popcount(v.u0[j]) + popcount(v.u1[j]) + popcount(v.u2[j]);
    } else {
      v.u0[j] = a; v.u1[j] = b; v.u2[j] = d; v.ucnt[j] = v.cnt[j];
    }
  }
  return v;
}

export function buildIndex(songs: Song[], opts: IndexOptions = {}): DetectIndex {
  const t0 = performance.now();
  const n = opts.ngram ?? 3;
  const maxGap = opts.maxGap ?? 0;
  const variants: Variant[] = [];
  const variantsBySong: number[][] = [];
  const songIdx = new Map<string, number>();
  const postings = new Map<number, number[]>();
  const put = (key: number, packed: number) => {
    const p = postings.get(key);
    if (p) p.push(packed); else postings.set(key, [packed]);
  };
  songs.forEach((song, si) => {
    songIdx.set(song.id, si);
    variantsBySong.push([]);
    const hasL = song.notes.some((x) => x.hand === 'L' && !x.tiedFromPrevious);
    const hasR = song.notes.some((x) => x.hand === 'R' && !x.tiedFromPrevious);
    // A one-handed song gets a single variant, labelled with the hand it uses.
    const list: HandsSetting[] = hasL && hasR ? ['both', 'R', 'L'] : hasL ? ['L'] : ['R'];
    for (const hands of list) {
      const v = buildVariant(song, si, hands, variants.length);
      if (!v || v.n >= 65536) continue;
      variants.push(v);
      variantsBySong[si].push(v.id);
      for (let s = 0; s < v.n; s++) {
        const packed = v.id * 65536 + s;
        if (n && s + n <= v.n) {
          put(ngramKey(v.top, s, n), packed);
          let chord = false;
          for (let i = 0; i < n; i++) if (v.cnt[s + i] > 1) chord = true;
          if (chord) put(BOTTOM_BASE + ngramKey(v.bot, s, n), packed);
        }
        for (let g = 1; g <= maxGap && s + g < v.n; g++) put(pairKey(g, v.top[s], v.top[s + g]), packed);
      }
    }
  });
  return { songs, songIdx, variants, variantsBySong, n, maxGap, postings, buildMs: performance.now() - t0 };
}

/** A played chord: notes whose onsets fall within the grouping window. */
export type PlayedEvent = {
  onMs: number;
  m0: number; m1: number; m2: number; cnt: number;
  pitches: number[]; // sorted descending
};

export function newPlayedEvent(n: PlayedNote): PlayedEvent {
  const e: PlayedEvent = { onMs: n.onMs, m0: 0, m1: 0, m2: 0, cnt: 0, pitches: [] };
  addToEvent(e, n.pitch);
  return e;
}

export function addToEvent(e: PlayedEvent, pitch: number) {
  const bit = pitchBit(pitch);
  if (bit < 32) e.m0 |= 1 << bit; else if (bit < 64) e.m1 |= 1 << (bit - 32); else e.m2 |= 1 << (bit - 64);
  e.cnt = popcount(e.m0) + popcount(e.m1) + popcount(e.m2);
  if (!e.pitches.includes(pitch)) {
    e.pitches.push(pitch);
    e.pitches.sort((a, b) => b - a);
  }
}

/** Played notes whose onsets are this close to a chord's first note belong to that chord. */
export const DEFAULT_CHORD_MS = 60;

/** Group played notes into chords (onsets within `chordMs` of the chord's first note). */
export function groupPlayed(notes: PlayedNote[], chordMs = DEFAULT_CHORD_MS): PlayedEvent[] {
  const out: PlayedEvent[] = [];
  for (const n of [...notes].sort((a, b) => a.onMs - b.onMs)) {
    const last = out[out.length - 1];
    if (last && n.onMs - last.onMs <= chordMs) addToEvent(last, n.pitch);
    else out.push(newPlayedEvent(n));
  }
  return out;
}

export type IndexHit = { variant: number; pos: number; votes: number };

/**
 * Look up the most recent played events. Every matching n-gram or event pair votes for the score
 * event that the last played event would correspond to ("diagonal" voting); votes are pooled per
 * (variant, position) and smoothed over ±1 event to absorb extra and missing events.
 */
export function lookupCandidates(
  index: DetectIndex,
  events: PlayedEvent[],
  opts: { maxCandidates?: number; ends?: number; variants?: Set<number>; pairWeight?: number; bottomWeight?: number; maxPosting?: number } = {},
): IndexHit[] {
  const { n, maxGap } = index;
  const last = events.length - 1;
  if (last < 1) return [];
  const maxC = opts.maxCandidates ?? 12;
  const ends = opts.ends ?? 5;
  const pairW = opts.pairWeight ?? 0.35;
  const bottomW = opts.bottomWeight ?? 1;
  const maxPosting = opts.maxPosting ?? 2000;
  const votes = new Map<number, number>();
  const vote = (key: number, offset: number, w: number) => {
    const p = index.postings.get(key);
    if (!p || p.length > maxPosting) return;
    // Very common keys say little; weight them down.
    const ww = p.length > 32 ? (w * 32) / p.length : w;
    for (const packed of p) {
      const v = Math.floor(packed / 65536);
      if (opts.variants && !opts.variants.has(v)) continue;
      const pos = (packed % 65536) + offset;
      if (pos >= index.variants[v].n) continue;
      const k = v * 65536 + pos;
      votes.set(k, (votes.get(k) ?? 0) + ww);
    }
  };
  const top = (e: number, alt: boolean) => {
    const ps = events[e].pitches;
    return Math.min(127, Math.max(0, alt && ps.length > 1 ? ps[1] : ps[0]));
  };
  const bottom = (e: number) => {
    const ps = events[e].pitches;
    return Math.min(127, Math.max(0, ps[ps.length - 1]));
  };
  const lo = Math.max(0, last - ends + 1);
  for (let e = last; e >= lo; e--) {
    const after = last - e; // played events after e ≈ score events after it
    // n-grams ending at e: consecutive, or skipping one spurious event (extra note, split chord)
    if (n && e - n + 1 >= 0) {
      const patterns: [number[], number][] = [[Array.from({ length: n }, (_, i) => e - n + 1 + i), 1]];
      if (e - n >= 0) {
        for (let skip = 1; skip < n; skip++) {
          const sel: number[] = [];
          for (let i = e - n; i <= e; i++) if (i !== e - n + skip) sel.push(i);
          patterns.push([sel, 0.6]);
        }
      }
      for (const [sel, w] of patterns) {
        for (let alt = -1; alt < n; alt++) {
          if (alt >= 0 && events[sel[alt]].pitches.length < 2) continue;
          let k = 0;
          for (let i = 0; i < n; i++) k = k * 128 + top(sel[i], i === alt);
          vote(k, n - 1 + after, alt < 0 ? w : w * 0.6);
        }
        // bass line: lowest pitches, where the n-gram holds a chord
        if (sel.some((i) => events[i].pitches.length > 1)) {
          let k = 0;
          for (let i = 0; i < n; i++) k = k * 128 + bottom(sel[i]);
          vote(BOTTOM_BASE + k, n - 1 + after, w * bottomW);
        }
      }
    }
    // pairs (i, e): the score gap may differ by one from the played gap
    for (let d = 1; d <= maxGap && e - d >= 0; d++) {
      const p1 = top(e - d, false), p2 = top(e, false);
      for (let g = Math.max(1, d - 1); g <= Math.min(maxGap, d + 1); g++) vote(pairKey(g, p1, p2), g + after, g === d ? pairW : pairW * 0.5);
    }
  }
  const smooth = (k: number) => (votes.get(k) ?? 0) + 0.5 * ((votes.get(k - 1) ?? 0) + (votes.get(k + 1) ?? 0));
  const sorted = [...votes.keys()].map((k) => [k, smooth(k)] as const).sort((a, b) => b[1] - a[1]);
  const out: IndexHit[] = [];
  for (const [k, w] of sorted) {
    const v = Math.floor(k / 65536), pos = k % 65536;
    if (out.some((h) => h.variant === v && Math.abs(h.pos - pos) <= 3)) continue;
    out.push({ variant: v, pos, votes: w });
    if (out.length >= maxC) break;
  }
  return out;
}
