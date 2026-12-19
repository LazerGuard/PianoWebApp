import { useEffect, useSyncExternalStore } from 'react';
import type { InputListener } from './events';
import { getMidi, type MidiManager, type MidiSnapshot } from './midiInput';

export type UseMidi = MidiSnapshot & {
  manager: MidiManager;
  select: (id: string | undefined) => void;
  setKeyboardEnabled: (on: boolean) => void;
  setLatency: (ms: number) => void;
  retry: () => void;
  /** Ask for MIDI access; call from a click. */
  connect: () => void;
  /** Fresh MIDIAccess + re-scan + re-attach (after the piano slept). */
  reconnect: () => void;
};

/**
 * React hook over the app-wide MIDI manager. Requests access on first mount.
 * `onEvent` (optional) is subscribed for the component's lifetime; keep it stable or accept re-subscription.
 */
export function useMidi(onEvent?: InputListener, opts: { keyboard?: boolean } = {}): UseMidi {
  const m = getMidi();
  const snap = useSyncExternalStore((cb) => m.onChange(cb), m.getSnapshot, m.getSnapshot);
  useEffect(() => {
    void m.autoInit();
  }, [m]);
  useEffect(() => {
    if (!onEvent) return;
    return m.subscribe(onEvent);
  }, [m, onEvent]);
  useEffect(() => {
    if (opts.keyboard === undefined) return;
    m.setKeyboardEnabled(opts.keyboard);
  }, [m, opts.keyboard]);
  return {
    ...snap,
    manager: m,
    select: (id) => m.select(id),
    setKeyboardEnabled: (on) => m.setKeyboardEnabled(on),
    setLatency: (ms) => m.setLatency(ms),
    retry: () => void m.init(),
    connect: () => void m.init(),
    reconnect: () => void m.reconnect(),
  };
}
