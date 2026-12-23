// The app-wide link between the computer with the piano and another device (an iPad on the music stand).
// Each device remembers its side, so after pairing once both sides find each other again by themselves.
import { useSyncExternalStore } from 'react';
import { getActiveTab } from '../core/activeTab';
import { getMidi } from '../midi/midiInput';
import type { SyncState } from '../sync/session';
import { LinkHost, type HostState } from './host';
import { newCode, normaliseCode } from './protocol';
import { LinkReceiver, type ReceiverState } from './receiver';

export { formatCode, normaliseCode } from './protocol';
export type { HostState } from './host';
export type { ReceiverProblem, ReceiverState } from './receiver';

export type LinkState =
  | { role: 'none' }
  | ({ role: 'host'; code: string; /** Another tab of this browser has the link. */ elsewhere?: boolean } & HostState)
  | ({ role: 'receiver'; code: string } & ReceiverState);

const KEY = 'piano-practice-link';
type Saved = { role?: 'host' | 'receiver'; hostCode?: string; joinCode?: string };
const load = (): Saved => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Saved;
  } catch {
    return {};
  }
};
const save = (patch: Saved) => localStorage.setItem(KEY, JSON.stringify({ ...load(), ...patch }));

class LinkManager {
  private state: LinkState = { role: 'none' };
  private listeners = new Set<() => void>();
  private active?: LinkHost | LinkReceiver;
  private started = false;
  private syncState: SyncState = { phase: 'idle' };
  private aliases = new Map<string, string>();

  getState = () => this.state;
  onChange = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private set(s: LinkState) {
    this.state = s;
    for (const fn of [...this.listeners]) fn();
  }

  getSync = () => this.syncState;
  private setSync = (s: SyncState) => {
    if (s.phase === 'done') for (const [from, to] of s.aliases) this.aliases.set(from, to);
    this.syncState = s;
    for (const fn of [...this.listeners]) fn();
  };
  /** iPad side: the computer opens its connection to the piano anew. */
  reconnectPiano() {
    if (this.active instanceof LinkReceiver) this.active.reconnectPiano();
  }
  /** Bring this device and the linked one up to date with each other. */
  sync() {
    this.active?.sync();
  }
  /** The song that took the place of a song which had been imported on both devices. */
  aliasOf = (songId: string) => this.aliases.get(songId);

  /** On page load: pick up the link of last time. */
  resume() {
    if (this.started) return;
    this.started = true;
    getActiveTab().onChange((owns) => {
      const s = this.state;
      if (s.role !== 'host') return;
      if (owns) this.share();
      else {
        this.active?.stop();
        this.active = undefined;
        this.set({ role: 'host', code: s.code, phase: 'retrying', devices: 0, elsewhere: true });
      }
    });
    const s = load();
    if (s.role === 'host') this.share();
    else if (s.role === 'receiver' && s.joinCode) this.join(s.joinCode);
  }

  /** Computer side: let devices with the code listen to this piano. The code stays the same from day to day. */
  share(fresh = false) {
    this.active?.stop();
    const code = (!fresh && normaliseCode(load().hostCode ?? '')) || newCode();
    save({ role: 'host', hostCode: code });
    this.started = true;
    this.set({ role: 'host', code, phase: 'starting', devices: 0 });
    this.active = new LinkHost(code, getMidi(), (s) => this.set({ role: 'host', code, ...s }), this.setSync);
  }

  /** iPad side: listen to the piano of the computer with this code. */
  join(input: string): boolean {
    const code = normaliseCode(input);
    if (!code) return false;
    this.started = true;
    if (this.state.role === 'receiver' && this.state.code === code) return true;
    this.active?.stop();
    save({ role: 'receiver', joinCode: code });
    this.set({ role: 'receiver', code, phase: 'connecting' });
    this.active = new LinkReceiver(code, getMidi(), (s) => this.set({ role: 'receiver', code, ...s }), this.setSync);
    return true;
  }

  stop() {
    this.active?.stop();
    this.active = undefined;
    this.setSync({ phase: 'idle' });
    save({ role: undefined });
    this.set({ role: 'none' });
  }
}

let singleton: LinkManager | undefined;
export const getLink = () => (singleton ??= new LinkManager());

export function useLink(): LinkState {
  const l = getLink();
  return useSyncExternalStore(l.onChange, l.getState, l.getState);
}

export function useSync(): SyncState {
  const l = getLink();
  return useSyncExternalStore(l.onChange, l.getSync, l.getSync);
}
