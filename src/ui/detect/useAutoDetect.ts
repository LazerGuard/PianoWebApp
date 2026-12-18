import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlayedNote, SessionJump, Song } from '../../core/types';
import { buildIndex, type DetectIndex } from '../../detect/index';
import { createTracker, type Tracker, type TrackerOptions, type TrackerResult } from '../../detect/tracker';

/** Registers a listener for played notes; returns an unsubscribe function. */
export type NoteSubscribe = (fn: (n: PlayedNote) => void) => () => void;

export type AutoDetectOptions = TrackerOptions & {
  enabled?: boolean; // default true
  onJump?: (jump: SessionJump, result: TrackerResult) => void;
};

export type AutoDetect = {
  result: TrackerResult;
  index: DetectIndex;
  reset: () => void;
};

const LISTENING: TrackerResult = { status: 'listening', confidence: 0, candidates: [] };

/**
 * Listen to played notes and work out which song (and where in it) the player is playing.
 * `songs` and `subscribe` should be stable (memoised) to avoid rebuilding the index / resubscribing.
 * Pass `songId` (and optionally `hands`) to only follow the position within a known song.
 */
export function useAutoDetect(songs: Song[], subscribe: NoteSubscribe, opts: AutoDetectOptions = {}): AutoDetect {
  const index = useMemo(() => buildIndex(songs), [songs]);
  const [result, setResult] = useState<TrackerResult>(LISTENING);
  const trackerRef = useRef<Tracker | undefined>(undefined);
  const { enabled = true, onJump, songId, hands, ...rest } = opts;
  const onJumpRef = useRef(onJump);
  const restRef = useRef(rest);
  useEffect(() => {
    onJumpRef.current = onJump;
    restRef.current = rest;
  });

  useEffect(() => {
    if (!enabled) return;
    const known = songId === undefined || index.songIdx.has(songId);
    const tracker = createTracker(index, { ...restRef.current, songId: known ? songId : undefined, hands });
    trackerRef.current = tracker;
    const unsubscribe = subscribe((n) => {
      const r = tracker.onNote(n);
      if (r.jumped) onJumpRef.current?.(r.jumped, r);
      setResult(r);
    });
    return () => {
      unsubscribe();
      if (trackerRef.current === tracker) trackerRef.current = undefined;
      setResult(LISTENING); // the next tracker starts from scratch
    };
  }, [index, subscribe, enabled, songId, hands]);

  const reset = useCallback(() => {
    trackerRef.current?.reset();
    setResult(LISTENING);
  }, []);

  return { result, index, reset };
}
