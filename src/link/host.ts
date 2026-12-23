// Computer side of the link: sends every note of the piano to the linked devices.
import type { DataConnection, Peer } from 'peerjs';
import type { InputEvent } from '../midi/events';
import type { MidiManager } from '../midi/midiInput';
import { SyncSession, type SyncState } from '../sync/session';
import { loadPeer, peerIdOf, peerOptions } from './peer';
import { parseReceiverMessage, type HostMessage } from './protocol';

export type HostState = {
  /** 'ready': devices can find this computer. 'retrying': not reachable for new devices (linked ones keep working). */
  phase: 'starting' | 'ready' | 'retrying';
  devices: number;
  error?: string;
};

/** The device pings every 2 s: this much silence means it is gone (locked, or out of Wi-Fi). */
const SILENT_MS = 10_000;
/** With a device listening, a silent piano is opened anew this often (see MidiManager.renewIfQuiet). */
const RENEW_MS = 120_000;
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 15_000;

/** The message for an input event, or undefined for notes that came over a link themselves. */
export function toMessage(e: InputEvent): HostMessage | undefined {
  if (e.source === 'remote') return undefined;
  if (e.type === 'noteon') return { t: 'on', p: e.note.pitch, v: e.note.velocity, at: e.rawMs };
  if (e.type === 'noteoff') return { t: 'off', p: e.pitch, at: e.rawMs };
  return { t: 'pedal', v: e.value, at: e.rawMs };
}

export class LinkHost {
  private peer?: Peer;
  private devices = new Map<DataConnection, number>(); // connection -> last heard
  private syncs = new Map<DataConnection, SyncSession>();
  private stopped = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryMs = RETRY_MIN_MS;
  private error?: string;
  private phase: HostState['phase'] = 'starting';
  private cleanup: (() => void)[] = [];
  private readonly code: string;
  private readonly midi: MidiManager;
  private readonly onState: (s: HostState) => void;
  private readonly onSync: (s: SyncState) => void;

  constructor(code: string, midi: MidiManager, onState: (s: HostState) => void, onSync: (s: SyncState) => void) {
    this.code = code;
    this.midi = midi;
    this.onState = onState;
    this.onSync = onSync;
    let piano = this.pianoKey();
    this.cleanup.push(
      midi.subscribe((e) => {
        const m = toMessage(e);
        if (m) this.broadcast(m);
      }),
      midi.onChange(() => {
        if (piano === this.pianoKey()) return;
        piano = this.pianoKey();
        this.broadcast(this.hello());
      }),
    );
    const timer = setInterval(() => {
      const now = performance.now();
      for (const [c, heard] of [...this.devices]) if (now - heard > SILENT_MS) this.drop(c);
    }, 2000);
    const renew = setInterval(() => {
      if (this.devices.size) void midi.renewIfQuiet();
    }, RENEW_MS);
    const wake = () => {
      if (this.phase === 'retrying') this.retry(0);
    };
    window.addEventListener('online', wake);
    this.cleanup.push(() => clearInterval(timer), () => clearInterval(renew), () => window.removeEventListener('online', wake));
    void this.open();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    for (const fn of this.cleanup) fn();
    for (const s of this.syncs.values()) s.dispose();
    this.syncs.clear();
    this.devices.clear();
    this.peer?.destroy();
  }

  sync() {
    for (const s of this.syncs.values()) s.start();
  }

  private pianoKey = () => {
    const s = this.midi.getSnapshot();
    return `${s.connected}|${s.selectedName ?? ''}`;
  };

  private hello(): HostMessage {
    const s = this.midi.getSnapshot();
    return { t: 'hello', connected: s.connected, ...(s.selectedName ? { piano: s.selectedName } : {}) };
  }

  private broadcast(m: HostMessage) {
    for (const c of this.devices.keys()) void c.send(m);
  }

  private emit(phase = this.phase, error = this.error) {
    this.phase = phase;
    this.error = error;
    if (!this.stopped) this.onState({ phase, devices: this.devices.size, ...(error ? { error } : {}) });
  }

  private drop(c: DataConnection) {
    if (!this.devices.delete(c)) return;
    this.syncs.get(c)?.dispose();
    this.syncs.delete(c);
    c.close();
    this.emit();
  }

  private async open() {
    let peer: Peer;
    try {
      const PeerClass = await loadPeer();
      if (this.stopped) return;
      peer = new PeerClass(peerIdOf(this.code), peerOptions());
    } catch {
      this.emit('retrying', 'Could not load the link. Check the internet connection.');
      this.retry();
      return;
    }
    this.peer = peer;
    peer.on('open', () => {
      this.retryMs = RETRY_MIN_MS;
      this.error = undefined;
      this.emit('ready');
    });
    peer.on('connection', (c) => this.accept(c));
    peer.on('error', (e) => {
      if (e.type === 'browser-incompatible') this.error = 'This browser cannot link to other devices.';
      else if (e.type === 'unavailable-id') this.error = 'This site is already open and linked in another tab or window. Close the other one to link from here.';
      else if (e.type !== 'webrtc') this.error = 'Could not reach the pairing service. Check the internet connection; trying again.';
    });
    // The pairing service went away. Linked devices are connected directly and keep working meanwhile.
    peer.on('disconnected', () => {
      if (this.stopped || peer !== this.peer) return;
      this.emit('retrying');
      this.retry();
    });
    peer.on('close', () => {
      if (this.stopped || peer !== this.peer) return;
      this.emit('retrying');
      this.retry();
    });
  }

  private retry(delay = this.retryMs) {
    clearTimeout(this.retryTimer);
    this.retryMs = Math.min(RETRY_MAX_MS, this.retryMs * 2);
    this.retryTimer = setTimeout(() => {
      if (this.stopped) return;
      if (this.peer && !this.peer.destroyed) {
        if (this.peer.disconnected) this.peer.reconnect();
      } else void this.open();
    }, delay);
  }

  private accept(c: DataConnection) {
    c.on('open', () => {
      if (this.stopped) return c.close();
      this.devices.set(c, performance.now());
      this.syncs.set(c, new SyncSession((m) => void c.send(m), this.onSync));
      void c.send(this.hello());
      this.emit();
      // Somebody is sitting down at the piano, or reloaded because nothing happened.
      void this.midi.renewIfQuiet();
    });
    c.on('data', (x) => {
      if (this.syncs.get(c)?.receive(x)) {
        this.devices.set(c, performance.now());
        return;
      }
      const m = parseReceiverMessage(x);
      if (!m || !this.devices.has(c)) return;
      this.devices.set(c, performance.now());
      if (m.t === 'reconnect') {
        void this.midi.reconnect();
        return;
      }
      void c.send({ t: 'pong', id: m.id, at: performance.now() } satisfies HostMessage);
    });
    c.on('close', () => this.drop(c));
    c.on('error', () => this.drop(c));
  }
}
