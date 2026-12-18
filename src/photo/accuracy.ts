// Accuracy harness: compares a photo-imported Song with a reference transcription of the same piece.
import type { ScoreNote, Song } from '../core/types';

export type MeasureAccuracy = {
  measure: number;
  reference: number;
  predicted: number;
  correct: number;
  pitchErrors: number;
  rhythmErrors: number;
  missing: number;
  extra: number;
};

export type AccuracyReport = {
  /** correct / reference notes (0-1). */
  noteAccuracy: number;
  /** Notes with the right pitch, onset and duration. */
  correct: number;
  referenceNotes: number;
  predictedNotes: number;
  /** Right onset, wrong pitch. */
  pitchErrors: number;
  /** Right pitch, wrong onset or duration (within the same measure). */
  rhythmErrors: number;
  /** Reference notes with no counterpart. */
  missing: number;
  /** Predicted notes with no counterpart. */
  extra: number;
  perMeasure: MeasureAccuracy[];
};

const EPS = 1e-3;

type Rel = { n: ScoreNote; onset: number; used: boolean };

function byMeasure(song: Song): Map<number, Rel[]> {
  const starts = new Map(song.measures.map((m) => [m.index, m.startBeats]));
  const map = new Map<number, Rel[]>();
  for (const n of song.notes) {
    if (n.tiedFromPrevious) continue; // a tie continuation is part of the previous note's rhythm
    const start = starts.get(n.measure) ?? 0;
    if (!map.has(n.measure)) map.set(n.measure, []);
    map.get(n.measure)!.push({ n, onset: n.onsetBeats - start, used: false });
  }
  return map;
}

/** Duration including tied continuations, so a tied half = a half note. */
function tiedDurations(song: Song): Map<string, number> {
  const out = new Map<string, number>();
  const sorted = [...song.notes].sort((a, b) => a.onsetBeats - b.onsetBeats);
  const open = new Map<string, { id: string; end: number }>();
  for (const n of sorted) {
    const k = `${n.hand}${n.pitch}`;
    const o = open.get(k);
    if (n.tiedFromPrevious && o && Math.abs(o.end - n.onsetBeats) < EPS) {
      out.set(o.id, (out.get(o.id) ?? 0) + n.durationBeats);
      o.end = n.onsetBeats + n.durationBeats;
    } else {
      out.set(n.id, n.durationBeats);
      open.set(k, { id: n.id, end: n.onsetBeats + n.durationBeats });
    }
  }
  return out;
}

/**
 * Aligns measure by measure (by bar number), then within each bar:
 * 1. exact matches (pitch, onset, duration, hand ignored) -> correct;
 * 2. same pitch + same onset, different duration -> rhythm error;
 * 3. same pitch, different onset (nearest first) -> rhythm error;
 * 4. same onset, different pitch -> pitch error;
 * leftovers are missing (reference) or extra (predicted).
 */
export function compareToReference(predicted: Song, reference: Song): AccuracyReport {
  const P = byMeasure(predicted);
  const R = byMeasure(reference);
  const pDur = tiedDurations(predicted);
  const rDur = tiedDurations(reference);
  const nums = [...new Set([...P.keys(), ...R.keys()])].sort((a, b) => a - b);
  const perMeasure: MeasureAccuracy[] = [];

  for (const m of nums) {
    const ps = P.get(m) ?? [];
    const rs = R.get(m) ?? [];
    const row: MeasureAccuracy = { measure: m, reference: rs.length, predicted: ps.length, correct: 0, pitchErrors: 0, rhythmErrors: 0, missing: 0, extra: 0 };
    const pass = (match: (r: Rel, p: Rel) => boolean, key: 'correct' | 'pitchErrors' | 'rhythmErrors', cost?: (r: Rel, p: Rel) => number) => {
      for (const r of rs) {
        if (r.used) continue;
        let best: Rel | undefined;
        let bestCost = Infinity;
        for (const p of ps) {
          if (p.used || !match(r, p)) continue;
          const c = cost ? cost(r, p) : 0;
          if (c < bestCost) {
            best = p;
            bestCost = c;
          }
        }
        if (best) {
          r.used = best.used = true;
          row[key]++;
        }
      }
    };
    const sameOnset = (r: Rel, p: Rel) => Math.abs(r.onset - p.onset) < EPS;
    const sameDur = (r: Rel, p: Rel) => Math.abs((rDur.get(r.n.id) ?? r.n.durationBeats) - (pDur.get(p.n.id) ?? p.n.durationBeats)) < EPS;
    pass((r, p) => r.n.pitch === p.n.pitch && sameOnset(r, p) && sameDur(r, p), 'correct');
    pass((r, p) => r.n.pitch === p.n.pitch && sameOnset(r, p), 'rhythmErrors');
    pass((r, p) => r.n.pitch === p.n.pitch, 'rhythmErrors', (r, p) => Math.abs(r.onset - p.onset));
    pass((r, p) => sameOnset(r, p) && r.n.hand === p.n.hand, 'pitchErrors', (r, p) => Math.abs(r.n.pitch - p.n.pitch));
    pass((r, p) => sameOnset(r, p), 'pitchErrors', (r, p) => Math.abs(r.n.pitch - p.n.pitch));
    row.missing = rs.filter((r) => !r.used).length;
    row.extra = ps.filter((p) => !p.used).length;
    perMeasure.push(row);
  }

  const sum = (k: keyof MeasureAccuracy) => perMeasure.reduce((s, r) => s + r[k], 0);
  const referenceNotes = sum('reference');
  const correct = sum('correct');
  return {
    noteAccuracy: referenceNotes ? correct / referenceNotes : sum('predicted') ? 0 : 1,
    correct,
    referenceNotes,
    predictedNotes: sum('predicted'),
    pitchErrors: sum('pitchErrors'),
    rhythmErrors: sum('rhythmErrors'),
    missing: sum('missing'),
    extra: sum('extra'),
    perMeasure,
  };
}

/** One-line summary for logs and the dev harness. */
export function formatAccuracy(r: AccuracyReport): string {
  return `${(r.noteAccuracy * 100).toFixed(1)}% correct (${r.correct}/${r.referenceNotes}); pitch ${r.pitchErrors}, rhythm ${r.rhythmErrors}, missing ${r.missing}, extra ${r.extra}`;
}
