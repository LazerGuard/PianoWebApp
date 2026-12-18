// Stitched page JSON -> Song (+ MusicXML via the shared generator).
import { songToMusicXml } from '../core/musicxml';
import type { Hand, Measure, ScoreNote, Song } from '../core/types';
import { barBeats, eventBeats, isWholeBarRest, keyName, parsePitchName, splitVoices, voiceBeats } from './notation';
import type { StitchedMeasure, StitchedScore } from './types';

const EPS = 1e-6;

type Draft = Omit<ScoreNote, 'id'> & { tieStart?: boolean };

/** Notes of one stitched measure, with onsets starting at `startBeats`. Unreadable or out-of-range pitches are skipped. */
export function measureNoteDrafts(sm: StitchedMeasure, startBeats: number): Draft[] {
  const nominal = barBeats(sm.timeSig);
  const out: Draft[] = [];
  for (const [staff, hand] of [['right', 'R'], ['left', 'L']] as [('right' | 'left'), Hand][]) {
    for (const list of splitVoices(sm.source.staves[staff]).values()) {
      const wholeRest = isWholeBarRest(list);
      let t = startBeats;
      for (const e of list) {
        const dur = wholeRest ? nominal : eventBeats(e);
        if (e.kind !== 'rest') {
          (e.pitches ?? []).forEach((name, i) => {
            const pitch = parsePitchName(name);
            if (pitch === null || pitch < 21 || pitch > 108) return;
            const d: Draft = { pitch, onsetBeats: t, durationBeats: dur, hand, measure: sm.number };
            const f = e.fingering?.[i];
            if (f && f >= 1 && f <= 5) d.finger = f;
            if (e.tieStart) d.tieStart = true;
            out.push(d);
          });
        }
        t += dur;
      }
    }
  }
  return out;
}

/** Length the measure actually occupies: nominal, except a short (pickup) first measure. */
export function measureLength(sm: StitchedMeasure, isFirst: boolean): number {
  const nominal = barBeats(sm.timeSig);
  if (!isFirst) return nominal;
  let longest = 0;
  for (const staff of ['right', 'left'] as const)
    for (const list of splitVoices(sm.source.staves[staff]).values()) longest = Math.max(longest, voiceBeats(list, nominal));
  return longest > EPS && longest < nominal - EPS ? longest : nominal;
}

/** Marks tie continuations: a note whose onset meets the end of a tieStart note of the same hand and pitch. */
function resolveTies(drafts: Draft[]): void {
  const pending = new Map<string, number>(); // `${hand}${pitch}` -> end beat
  for (const d of drafts) {
    const k = `${d.hand}${d.pitch}`;
    const end = pending.get(k);
    if (end !== undefined && Math.abs(end - d.onsetBeats) < EPS) {
      d.tiedFromPrevious = true;
      pending.delete(k);
    } else if (end !== undefined && d.onsetBeats > end + EPS) {
      pending.delete(k);
    }
    if (d.tieStart) pending.set(k, d.onsetBeats + d.durationBeats);
  }
}

export type SongMeta = { id?: string; title?: string; composer?: string; tempoBpm?: number; createdAt?: string };

/** Builds a Song (without MusicXML) from a stitched score. */
export function scoreToSong(score: StitchedScore, meta: SongMeta = {}): Song {
  const measures: Measure[] = [];
  let drafts: Draft[] = [];
  let t = 0;
  score.measures.forEach((sm, i) => {
    const len = measureLength(sm, i === 0);
    measures.push({ index: sm.number, startBeats: t, lengthBeats: len, timeSig: sm.timeSig });
    drafts = drafts.concat(measureNoteDrafts(sm, t));
    t += len;
  });
  drafts.sort((a, b) => a.onsetBeats - b.onsetBeats || a.pitch - b.pitch);
  resolveTies(drafts);
  const notes: ScoreNote[] = drafts.map(({ tieStart: _t, ...d }, i) => ({ ...d, id: `n${i}` }));
  return {
    id: meta.id ?? `photo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    title: meta.title?.trim() || score.title || 'Untitled (photo import)',
    composer: meta.composer?.trim() || score.composer || undefined,
    source: 'photo',
    key: keyName(score.keyFifths, score.mode),
    tempoBpm: meta.tempoBpm && meta.tempoBpm > 0 ? meta.tempoBpm : score.tempoBpm && score.tempoBpm > 0 ? score.tempoBpm : 90,
    timeSig: score.timeSig,
    measures,
    notes,
    createdAt: meta.createdAt ?? new Date().toISOString(),
  };
}

/** Song with MusicXML attached (songToMusicXml comes from the shared library package). */
export function scoreToSongWithXml(score: StitchedScore, meta: SongMeta = {}): Song {
  const song = scoreToSong(score, meta);
  return { ...song, musicXml: songToMusicXml(song) };
}
