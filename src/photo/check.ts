// Sanity checks on a stitched score: the review UI highlights every measure with an issue.
import { barBeats, parsePitchName, splitVoices, voiceBeats } from './notation';
import type { MeasureIssue, StitchedScore } from './types';

const EPS = 1e-6;
const fmt = (b: number) => (Math.round(b * 1000) / 1000).toString();

export function checkScore(score: StitchedScore): MeasureIssue[] {
  const issues: MeasureIssue[] = [];
  const count = score.measures.length;
  for (const sm of score.measures) {
    const nominal = barBeats(sm.timeSig);
    const isFirst = sm.number === 1;
    const isLast = sm.number === count;
    if (sm.source.uncertain) {
      issues.push({ measure: sm.number, kind: 'uncertain', message: `Claude was unsure${sm.source.uncertainReason ? `: ${sm.source.uncertainReason}` : ''}` });
    }
    for (const staff of ['right', 'left'] as const) {
      const events = sm.source.staves[staff];
      const hand = staff === 'right' ? 'Right hand' : 'Left hand';
      if (events.length === 0) {
        issues.push({ measure: sm.number, kind: 'empty', staff, message: `${hand}: nothing read` });
        continue;
      }
      for (const [voice, list] of splitVoices(events)) {
        const total = voiceBeats(list, nominal);
        const short = total < nominal - EPS;
        const long = total > nominal + EPS;
        // A pickup first bar and an incomplete last bar are normal.
        if (long || (short && !isFirst && !isLast)) {
          const v = splitVoices(events).size > 1 ? ` voice ${voice}` : '';
          issues.push({
            measure: sm.number,
            kind: 'duration',
            staff,
            voice,
            message: `${hand}${v}: ${fmt(total)} beats, expected ${fmt(nominal)} (${sm.timeSig[0]}/${sm.timeSig[1]})`,
          });
        }
      }
      for (const e of events) {
        if (e.kind === 'rest') continue;
        for (const name of e.pitches ?? []) {
          const midi = parsePitchName(name);
          if (midi === null) issues.push({ measure: sm.number, kind: 'pitch', staff, message: `${hand}: can't read pitch "${name}"` });
          else if (midi < 21 || midi > 108) issues.push({ measure: sm.number, kind: 'range', staff, message: `${hand}: ${name} is outside the piano range` });
        }
      }
    }
  }
  return issues;
}

/** Issues grouped by measure number. */
export function issuesByMeasure(issues: MeasureIssue[]): Map<number, MeasureIssue[]> {
  const map = new Map<number, MeasureIssue[]>();
  for (const i of issues) {
    if (!map.has(i.measure)) map.set(i.measure, []);
    map.get(i.measure)!.push(i);
  }
  return map;
}
