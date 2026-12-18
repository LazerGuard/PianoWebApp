// Joins page readings into one continuous score.
import type { PageReading, StitchedMeasure, StitchedScore } from './types';

/**
 * Renumbers measures continuously across pages, carries key and time signature forward
 * (a page header that differs from the running value counts as a change at its first bar),
 * and takes title/composer/tempo from the first page that has them (page 1 first).
 * Pages that are null (not read yet, or failed) are skipped.
 */
export function stitchPages(pages: (PageReading | null | undefined)[]): StitchedScore {
  const read = pages.map((p, i) => ({ p, i })).filter((x): x is { p: PageReading; i: number } => !!x.p);
  const first = read[0]?.p.page;
  const score: StitchedScore = {
    title: first?.title ?? read.find((x) => x.p.page.title)?.p.page.title,
    composer: first?.composer ?? read.find((x) => x.p.page.composer)?.p.page.composer,
    tempoText: first?.tempoText,
    tempoBpm: first?.tempoBpm ?? read.find((x) => x.p.page.tempoBpm)?.p.page.tempoBpm,
    keyFifths: first?.keySignatureFifths ?? 0,
    mode: first?.mode ?? 'major',
    timeSig: first?.timeSignature ?? [4, 4],
    measures: [],
  };
  let ts: [number, number] = score.timeSig;
  let key = score.keyFifths;
  let n = 0;
  for (const { p, i } of read) {
    p.measures.forEach((m, j) => {
      let tsChanged = false;
      let keyChanged = false;
      const nextTs = m.timeSignature ?? (j === 0 ? p.page.timeSignature : undefined);
      const nextKey = m.keySignatureFifths ?? (j === 0 ? p.page.keySignatureFifths : undefined);
      if (nextTs && (nextTs[0] !== ts[0] || nextTs[1] !== ts[1])) {
        ts = [nextTs[0], nextTs[1]];
        tsChanged = n > 0;
      }
      if (nextKey !== undefined && nextKey !== key) {
        key = nextKey;
        keyChanged = n > 0;
      }
      n += 1;
      const sm: StitchedMeasure = {
        number: n,
        pageIndex: i,
        indexInPage: j,
        printedNumber: m.number,
        timeSig: ts,
        keyFifths: key,
        timeSigChanged: tsChanged,
        keyChanged,
        source: m,
      };
      score.measures.push(sm);
    });
  }
  return score;
}
