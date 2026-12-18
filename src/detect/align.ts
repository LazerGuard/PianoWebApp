// Local alignment of the most recent played events against a stretch of a score variant.
// The alignment is anchored at the last played event and may start anywhere (Smith-Waterman
// style). Older events are discounted by `decay` per played event, so a score is a "recent
// evidence" measure: steady state for perfect playing is 1 / (1 - decay).
import { popcount, type PlayedEvent, type Variant } from './index';

export type AlignParams = {
  decay: number; // per played event
  mismatch: number; // gain for sim = 0 (negative)
  insCost: number; // extra played event
  delCost: number; // missed score event
  splitCost: number; // one score chord played as two events / two score events played as one
};

export const DEFAULT_ALIGN: AlignParams = { decay: 0.85, mismatch: -0.5, insCost: 0.6, delCost: 0.6, splitCost: 0.15 };

const OP_START = 0, OP_MATCH = 1, OP_INS = 2, OP_DEL = 3, OP_SPLIT = 4, OP_MERGE = 5;

let H = new Float64Array(0);
let OP = new Uint8Array(0);

function gain(inter: number, cp: number, cs: number, mismatch: number): number {
  const sim = inter / (cp > cs ? cp : cs);
  return sim * (1 - mismatch) + mismatch;
}

export type AlignResult = {
  a: number; // first score event of the window
  scores: Float64Array; // scores[j - a] = best score with the last played event aligned up to event j
};

/** Align played events P (oldest first) against v's events [a, b). */
export function alignWindow(v: Variant, a: number, b: number, P: PlayedEvent[], prm: AlignParams): AlignResult {
  const M = P.length;
  const W = b - a;
  const cols = W + 1;
  const size = (M + 1) * cols;
  if (H.length < size) { H = new Float64Array(size * 2); OP = new Uint8Array(size * 2); }
  const lam = prm.decay, lam2 = lam * lam, mm = prm.mismatch, ins = prm.insCost, del = prm.delCost, sc = prm.splitCost;
  for (let j = 0; j <= W; j++) { H[j] = 0; OP[j] = OP_START; }
  for (let i = 1; i <= M; i++) {
    const p = P[i - 1];
    const q = i >= 2 ? P[i - 2] : undefined;
    const r = i * cols, r1 = r - cols, r2 = r1 - cols;
    H[r] = 0; OP[r] = OP_START;
    // union of the two latest played events (split chord)
    let q0 = 0, q1 = 0, q2 = 0, qc = 0;
    if (q) { q0 = p.m0 | q.m0; q1 = p.m1 | q.m1; q2 = p.m2 | q.m2; qc = popcount(q0) + popcount(q1) + popcount(q2); }
    for (let j = 1; j <= W; j++) {
      const s = a + j - 1;
      let best = 0, op = OP_START;
      const inter = popcount(p.m0 & v.m0[s]) + popcount(p.m1 & v.m1[s]) + popcount(p.m2 & v.m2[s]);
      let x = lam * H[r1 + j - 1] + gain(inter, p.cnt, v.cnt[s], mm);
      if (x > best) { best = x; op = OP_MATCH; }
      x = lam * H[r1 + j] - ins;
      if (x > best) { best = x; op = OP_INS; }
      x = H[r + j - 1] - del;
      if (x > best) { best = x; op = OP_DEL; }
      if (q && inter > 0) {
        const i2 = popcount(q0 & v.m0[s]) + popcount(q1 & v.m1[s]) + popcount(q2 & v.m2[s]);
        x = lam2 * H[r2 + j - 1] + gain(i2, qc, v.cnt[s], mm) - sc;
        if (x > best) { best = x; op = OP_SPLIT; }
      }
      if (j >= 2 && inter > 0) {
        const i2 = popcount(p.m0 & v.u0[s]) + popcount(p.m1 & v.u1[s]) + popcount(p.m2 & v.u2[s]);
        x = lam * H[r1 + j - 2] + gain(i2, p.cnt, v.ucnt[s], mm) - sc;
        if (x > best) { best = x; op = OP_MERGE; }
      }
      H[r + j] = best; OP[r + j] = op;
    }
  }
  return { a, scores: H.slice(M * cols + 1, M * cols + 1 + W) };
}

export type Trace = {
  pairs: [number, number][]; // (played event, score event) matches, oldest first
  hit: Uint8Array; // per played event: matched with similarity >= 0.5
};

const simOf = (p: PlayedEvent, a: number, b: number, c: number, cnt: number) =>
  (popcount(p.m0 & a) + popcount(p.m1 & b) + popcount(p.m2 & c)) / Math.max(p.cnt, cnt);

/**
 * Trace back from the end at score event `end`. Must directly follow alignWindow(v, a, b, P),
 * whose matrices it reads.
 */
export function traceback(v: Variant, a: number, b: number, P: PlayedEvent[], end: number): Trace {
  const M = P.length;
  const cols = b - a + 1;
  let i = M, j = end - a + 1;
  const pairs: [number, number][] = [];
  const hit = new Uint8Array(M);
  while (i > 0 && j > 0) {
    const op = OP[i * cols + j];
    const s = a + j - 1;
    if (op === OP_START) break;
    if (op === OP_MATCH) {
      pairs.push([i - 1, s]);
      if (simOf(P[i - 1], v.m0[s], v.m1[s], v.m2[s], v.cnt[s]) >= 0.5) hit[i - 1] = 1;
      i--; j--;
    } else if (op === OP_INS) i--;
    else if (op === OP_DEL) j--;
    else if (op === OP_SPLIT) {
      pairs.push([i - 2, s]);
      const p = P[i - 1], q = P[i - 2];
      const u = { ...p, m0: p.m0 | q.m0, m1: p.m1 | q.m1, m2: p.m2 | q.m2, cnt: 0 };
      u.cnt = popcount(u.m0) + popcount(u.m1) + popcount(u.m2);
      if (simOf(u, v.m0[s], v.m1[s], v.m2[s], v.cnt[s]) >= 0.5) hit[i - 1] = hit[i - 2] = 1;
      i -= 2; j--;
    } else {
      pairs.push([i - 1, s - 1]);
      if (simOf(P[i - 1], v.u0[s], v.u1[s], v.u2[s], v.ucnt[s]) >= 0.5) hit[i - 1] = 1;
      i--; j -= 2;
    }
  }
  pairs.reverse();
  return { pairs, hit };
}

/**
 * Tempo-invariant rhythm agreement of an alignment: inter-onset intervals of matched events are
 * converted to ms-per-beat ratios; the score is the mean closeness of each ratio to the median.
 * Returns undefined when there are fewer than 3 usable intervals.
 */
export function rhythmScore(pairs: [number, number][], P: PlayedEvent[], v: Variant): number | undefined {
  const ratios: number[] = [];
  for (let k = 1; k < pairs.length; k++) {
    const db = v.beat[pairs[k][1]] - v.beat[pairs[k - 1][1]];
    const dms = P[pairs[k][0]].onMs - P[pairs[k - 1][0]].onMs;
    if (db > 0.05 && dms > 20) ratios.push(dms / db);
  }
  if (ratios.length < 3) return undefined;
  const sorted = [...ratios].sort((x, y) => x - y);
  const med = sorted[sorted.length >> 1];
  let s = 0;
  for (const r of ratios) {
    const l = Math.log(r / med);
    s += Math.exp(-(l * l) / (2 * 0.25 * 0.25));
  }
  return s / ratios.length;
}
