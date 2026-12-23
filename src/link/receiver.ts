// iPad side of the link: finds the computer by its code, keeps the connection alive, and plays the notes it
// receives into the app's normal input stream.
import type { DataConnection, Peer } from 'peerjs';
import type { MidiManager } from '../midi/midiInput';
import { SyncSession, type SyncState } from '../sync/session';
import { loadPeer, peerIdOf, peerOptions } from './peer';
import { ClockSync, parseHostMessage, type ReceiverMessage } from './protocol';

export type ReceiverProblem =
  | 'offline' // the pairing service cannot be reached
  | 'not-found' // no computer with this code is online
  | 'blocked' // the computer is there, but the network does not let the devices connect
  | 'lost'; // it worked and then stopped

export type ReceiverState = { phase: 'connecting' | 'connected'; problem?: ReceiverProblem; rttMs?: number };

const CONNECT_TIMEOUT_MS = 15_000;
const PING_MS = 2000;
const SILENT_MS = 6000;
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 15_000;

export class LinkReceiver {
  private peer?: Peer;
  private conn?: DataConnection;
  private syncSession?: SyncSession;
  private attempt = 0; // events of an earlier attempt are ignored
  private stopped = false;
  private connected = false;
  private problem?: ReceiverProblem;
  private retryMs = RETRY_MIN_MS;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private timeout?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private clock = new ClockSync();
  private pings = new Map<number, number>(); // id -> sent
  private nextPing = 0;
  private lastHeard = 0;
  private readonly code: string;
  private readonly midi: MidiManager;
  private readonly onState: (s: ReceiverState) => void;
  private readonly onSync: (s: SyncState) => void;

  constructor(code: string, midi: MidiManager, onState: (s: ReceiverState) => void, onSync: (s: SyncState) => void) {
    this.code = code;
    this.midi = midi;
    this.onState = onState;
    this.onSync = onSync;
    document.addEventListener('visibilitychange', this.onVisible);
    window.addEventListener('online', this.onVisible);
    void this.connect();
  }

  stop() {
    this.stopped = true;
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('online', this.onVisible);
    this.teardown();
    this.midi.setRemote(undefined);
  }

  /** Have the computer open the piano anew. */
  reconnectPiano() {
    void this.conn?.send({ t: 'reconnect' } satisfies ReceiverMessage);
  }

  sync() {
    this.syncSession?.start();
  }

  /** Back from the lock screen: the connection has often died without a word, so find out at once. */
  private onVisible = () => {
    if (this.stopped || document.visibilityState !== 'visible') return;
    if (this.connected) {
      this.lastHeard = performance.now() - SILENT_MS + 1500;
      this.ping();
    } else if (this.retryTimer !== undefined) {
      this.retryMs = RETRY_MIN_MS;
      void this.connect();
    }
  };

  private emit() {
    if (this.stopped) return;
    const rttMs = this.connected ? this.clock.rttMs : undefined;
    this.onState({ phase: this.connected ? 'connected' : 'connecting', ...(this.problem ? { problem: this.problem } : {}), ...(rttMs !== undefined ? { rttMs } : {}) });
  }

  private teardown() {
    this.attempt++;
    clearTimeout(this.retryTimer);
    clearTimeout(this.timeout);
    clearInterval(this.heartbeat);
    this.retryTimer = undefined;
    this.connected = false;
    this.pings.clear();
    this.syncSession?.dispose();
    this.syncSession = undefined;
    this.conn?.close();
    this.peer?.destroy();
    this.conn = undefined;
    this.peer = undefined;
  }

  private fail(problem: ReceiverProblem) {
    this.teardown();
    if (this.stopped) return;
    this.problem = problem;
    this.midi.setRemote({ state: 'connecting' });
    this.emit();
    // While the screen is off, wait: becoming visible tries again.
    this.retryTimer = setTimeout(() => {
      if (document.visibilityState === 'visible') void this.connect();
    }, this.retryMs);
    this.retryMs = Math.min(RETRY_MAX_MS, this.retryMs * 2);
  }

  private async connect() {
    this.teardown();
    const id = this.attempt;
    const current = () => !this.stopped && this.attempt === id;
    this.clock = new ClockSync();
    this.midi.setRemote({ state: 'connecting' });
    this.emit();
    let introduced = false;
    this.timeout = setTimeout(() => {
      if (current()) this.fail(introduced ? 'blocked' : 'offline');
    }, CONNECT_TIMEOUT_MS);
    let peer: Peer;
    try {
      const PeerClass = await loadPeer();
      if (!current()) return;
      peer = new PeerClass(peerOptions());
    } catch {
      if (current()) this.fail('offline');
      return;
    }
    this.peer = peer;
    peer.on('error', (e) => {
      if (!current() || this.connected) return; // a live connection does not need the pairing service
      this.fail(e.type === 'peer-unavailable' ? 'not-found' : e.type === 'webrtc' ? 'blocked' : 'offline');
    });
    peer.on('open', () => {
      if (!current() || this.conn) return;
      introduced = true;
      const conn = peer.connect(peerIdOf(this.code), { reliable: true, serialization: 'json' });
      this.conn = conn;
      conn.on('open', () => {
        if (!current()) return;
        clearTimeout(this.timeout);
        this.connected = true;
        this.syncSession = new SyncSession((m) => void conn.send(m), this.onSync);
        this.problem = undefined;
        this.retryMs = RETRY_MIN_MS;
        this.lastHeard = performance.now();
        this.midi.setRemote({ state: 'connected', pianoConnected: false });
        for (let i = 0; i < 6; i++) setTimeout(() => current() && this.ping(), i * 60);
        // The computer may be busy loading: measure on until there is a quick round trip.
        for (let i = 1; i <= 25; i++) setTimeout(() => current() && !this.clock.settled && this.ping(), 400 + i * 400);
        this.heartbeat = setInterval(() => {
          if (performance.now() - this.lastHeard > SILENT_MS) this.fail('lost');
          else this.ping();
        }, PING_MS);
        this.emit();
      });
      conn.on('data', (x) => current() && this.receive(x));
      conn.on('close', () => current() && this.fail(this.connected ? 'lost' : 'blocked'));
      conn.on('error', () => current() && this.fail(this.connected ? 'lost' : 'blocked'));
    });
  }

  private ping() {
    const id = this.nextPing++;
    this.pings.set(id, performance.now());
    if (this.pings.size > 40) this.pings.delete(this.pings.keys().next().value!);
    void this.conn?.send({ t: 'ping', id } satisfies ReceiverMessage);
  }

  private receive(x: unknown) {
    const now = performance.now();
    if (this.syncSession?.receive(x)) {
      this.lastHeard = now;
      return;
    }
    const m = parseHostMessage(x);
    if (!m) return;
    this.lastHeard = now;
    switch (m.t) {
      case 'hello':
        this.midi.setRemote({ state: 'connected', piano: m.piano, pianoConnected: m.connected });
        break;
      case 'pong': {
        const sent = this.pings.get(m.id);
        if (sent === undefined) return;
        this.pings.delete(m.id);
        this.clock.add(sent, m.at, now);
        this.emit();
        break;
      }
      case 'on':
        this.midi.receiveRemote({ type: 'noteon', pitch: m.p, velocity: m.v }, this.clock.toLocal(m.at, now));
        break;
      case 'off':
        this.midi.receiveRemote({ type: 'noteoff', pitch: m.p }, this.clock.toLocal(m.at, now));
        break;
      case 'pedal':
        this.midi.receiveRemote({ type: 'pedal', value: m.v }, this.clock.toLocal(m.at, now));
        break;
    }
  }
}
