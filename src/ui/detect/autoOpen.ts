import type { TrackerResult } from '../../detect/tracker';

/** Confidence at which a recognised song is opened without asking. */
export const AUTO_OPEN_CONFIDENCE = 0.9;
/** How many consecutive notes must stay at that confidence (for the same song). */
export const AUTO_OPEN_STABLE_NOTES = 2;
/** Pages the player may be on when we jump away. On the Practise page the caller also asks for a pause first (see App). Settings (latency calibration) and Photo (editing) are excluded. */
export const AUTO_OPEN_PAGES: readonly string[] = ['library', 'progress', 'practise'];

export type AutoOpenOptions = {
  /** The "open automatically" setting; undefined counts as on. */
  enabled?: boolean;
  page: string;
  /** Song the player just undid; not reopened while the suppression lasts. */
  suppressedSongId?: string;
};

/** A pause this long after Undo lets the song open automatically again. */
export const UNDO_QUIET_MS = 10_000;

/** Set by Undo: `page` is the page returned to, `lastNoteMs` the latest note (or the Undo itself). */
export type UndoSuppression = { songId: string; page: string; lastNoteMs: number };

/** The suppression still in force after a note or a page change; undefined once it has lapsed. */
export function nextSuppression(
  s: UndoSuppression | undefined,
  event: { noteMs: number } | { page: string },
): UndoSuppression | undefined {
  if (!s) return undefined;
  if ('page' in event) return event.page === s.page ? s : undefined;
  return event.noteMs - s.lastNoteMs >= UNDO_QUIET_MS ? undefined : { ...s, lastNoteMs: event.noteMs };
}

function confident(r: TrackerResult): boolean {
  if (r.status !== 'tracking' || !r.songId || r.measure === undefined) return false;
  if (r.confidence < AUTO_OPEN_CONFIDENCE) return false;
  return !(r.ambiguousWith ?? []).some((a) => a.songId !== r.songId);
}

/**
 * Decide whether to open the detected song. `history` holds the results before `result`, oldest first.
 * Returns the song and bar to open, or undefined.
 */
export function shouldAutoOpen(
  result: TrackerResult,
  history: readonly TrackerResult[],
  opts: AutoOpenOptions,
): { songId: string; bar: number; hands?: 'L' | 'R' | 'both' } | undefined {
  if (opts.enabled === false || !AUTO_OPEN_PAGES.includes(opts.page)) return undefined;
  if (!confident(result) || result.songId === opts.suppressedSongId) return undefined;
  const recent = history.slice(history.length - (AUTO_OPEN_STABLE_NOTES - 1));
  if (recent.length < AUTO_OPEN_STABLE_NOTES - 1) return undefined;
  if (!recent.every((r) => confident(r) && r.songId === result.songId)) return undefined;
  return { songId: result.songId!, bar: result.measure!, hands: result.hands };
}
