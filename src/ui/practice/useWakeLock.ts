import { useCallback, useEffect, useRef } from 'react';

const KEEP_AWAKE_MS = 5 * 60 * 1000;

/**
 * Keeps the screen on while the player plays: the computer sees no mouse or keyboard input and would dim it.
 * Call the returned function on every note; the lock is released after five minutes without one.
 */
export function useWakeLock(): () => void {
  const lock = useRef<WakeLockSentinel | undefined>(undefined);
  const asking = useRef(false);
  const gone = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const release = useCallback(() => {
    void lock.current?.release().catch(() => undefined);
    lock.current = undefined;
  }, []);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      clearTimeout(timer.current);
      release();
    };
  }, [release]);
  return useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(release, KEEP_AWAKE_MS);
    if (asking.current || (lock.current && !lock.current.released) || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    asking.current = true;
    navigator.wakeLock
      .request('screen')
      .then((l) => {
        lock.current = l;
        if (gone.current) release();
      })
      .catch(() => undefined) // refused, e.g. on low battery: the screen just dims as usual
      .finally(() => {
        asking.current = false;
      });
  }, [release]);
}
