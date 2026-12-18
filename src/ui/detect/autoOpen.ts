import type { TrackerResult } from '../../detect/tracker';

/** Confidence at which a recognised song is opened without asking. */
export const AUTO_OPEN_CONFIDENCE = 0.9;
/** How many consecutive notes must stay at that confidence (for the same song). */
export const AUTO_OPEN_STABLE_NOTES = 2;
/** Pages the player may be on when we jump away. Settings (latency calibration) and Photo (editing) are excluded. */
export const AUTO_OPEN_PAGES: readonly string[] = ['library', 'progress'];

export type AutoOpenOptions = {
  /** The "open automatically" setting; undefined counts as on. */
  enabled?: boolean;
  page: string;
};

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
  if (!confident(result)) return undefined;
  const recent = history.slice(history.length - (AUTO_OPEN_STABLE_NOTES - 1));
  if (recent.length < AUTO_OPEN_STABLE_NOTES - 1) return undefined;
  if (!recent.every((r) => confident(r) && r.songId === result.songId)) return undefined;
  return { songId: result.songId!, bar: result.measure!, hands: result.hands };
}
