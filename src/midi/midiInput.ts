// Web MIDI input: device listing, remembered device, auto-reconnect, latency-corrected events.
import { loadSettings, saveSettings } from '../core/settings';
import type { ActiveTab } from '../core/activeTab';
import { InputBus, parseMidiMessage, type InputListener } from './events';
import { attachKeyboardFallback } from './keyboard';

export type MidiStatus =
  | 'idle' // not requested yet
  | 'pending' // waiting for permission
  | 'ready' // access granted (may still have no device)
  | 'unsupported' // no Web MIDI (Safari, insecure context...)
  | 'denied' // user or policy refused
  | 'error';

export type MidiInputInfo = { id: string; name: string; manufacturer?: string; connected: boolean };

/** The piano of a linked computer (see src/link). */
export type RemotePiano = { state: 'connecting' } | { state: 'connected'; piano?: string; pianoConnected: boolean };
export type RemoteInput = { type: 'noteon'; pitch: number; velocity: number } | { type: 'noteoff'; pitch: number } | { type: 'pedal'; value: number };

export type MidiSnapshot = {
  status: MidiStatus;
  error?: string;
  inputs: MidiInputInfo[];
  selectedId?: string;
  selectedName?: string;
  connected: boolean; // selected device is present and open
  /** Set when a remembered piano is not visible (e.g. after it slept); explains what to do in the current browser. */
  deviceHint?: string;
  keyboardEnabled: boolean;
  keyboardOctave: number;
  latencyMs: number;
  /** Set while this device is linked (or linking) to a computer with a piano. */
  remote?: RemotePiano;
};

/** A piano that has been silent this long may be asleep, or its port dead: renewing the port cannot cut off playing. */
const QUIET_MS = 30_000;
/** After this long even a key that still counts as held is no reason to wait: its release may be what got lost. */
const DEAD_MS = 120_000;
const CLOSE_WAIT_MS = 1000;

const within = (p: Promise<unknown> | undefined, ms: number) =>
  Promise.race([Promise.resolve(p).catch(() => undefined), new Promise((r) => setTimeout(r, ms))]);

export const isFirefox = () => typeof navigator !== 'undefined' && /firefox/i.test(navigator.userAgent);

/** Plain-language help when MIDI access fails. Firefox fails silently in ways Chrome doesn't, so it gets its own steps. */
export function midiFailureHelp(err: unknown): { denied: boolean; message: string } {
  const name = (err as DOMException)?.name;
  const raw = (err as Error)?.message ?? String(err);
  const denied = name === 'SecurityError' || name === 'NotAllowedError';
  if (isFirefox()) {
    return {
      denied,
      message:
        'Firefox did not give access to the piano. Firefox only sees MIDI devices that were plugged in and switched on when Firefox started, and otherwise refuses without asking. ' +
        'Fix: switch the piano on, quit Firefox completely (all windows), reopen this page and press Connect piano, then allow the "site permission add-on" prompt. ' +
        'Also close other programs using the piano (Yamaha apps, a DAW, a Chrome tab). If you once chose "Never allow", remove the site under Add-ons and themes › Site permissions. ' +
        `(${raw})`,
    };
  }
  return {
    denied,
    message: denied
      ? 'MIDI permission was denied. Allow MIDI access for this site (lock icon in the address bar), then press Connect piano. The computer keyboard still works.'
      : `Could not open MIDI: ${raw}`,
  };
}

/** True when this site already has MIDI permission, so asking again shows no prompt. */
export async function midiPermissionGranted(): Promise<boolean> {
  try {
    const st = await navigator.permissions?.query({ name: 'midi' as PermissionName });
    return st?.state === 'granted';
  } catch {
    return false;
  }
}

export function isWebMidiSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
}

/** Notes can arrive now: from a piano on this device or on a linked computer. */
export const pianoLive = (m: MidiSnapshot) => m.connected || (m.remote?.state === 'connected' && m.remote.pianoConnected);

export class MidiManager {
  readonly bus = new InputBus();
  private access?: MIDIAccess;
  private attached?: MIDIInput;
  private held = new Set<number>(); // pitches sounding on the attached port
  private remoteHeld = new Set<number>(); // pitches sounding on the linked computer's piano
  private snapshot: MidiSnapshot;
  private stateListeners = new Set<() => void>();
  private detachKeyboard?: () => void;
  private initPromise?: Promise<void>;
  private needsRebind = false;
  private seenPorts = new Set<MIDIInput>();
  private lastMessageMs = -Infinity; // any message from the piano, on this page's clock
  private renewing?: Promise<void>;
  private quiet = false; // hold back state changes while the port is swapped
  private openFailed = false;
  private released = false; // another tab has the piano

  constructor() {
    const s = loadSettings();
    this.snapshot = {
      status: 'idle',
      inputs: [],
      selectedId: s.midiInputId,
      selectedName: s.midiInputName,
      connected: false,
      keyboardEnabled: false,
      keyboardOctave: 0,
      latencyMs: s.latencyMs,
    };
  }

  subscribe(fn: InputListener): () => void {
    return this.bus.subscribe(fn);
  }

  /** Listen to status/device changes (for React's useSyncExternalStore). */
  onChange(fn: () => void): () => void {
    this.stateListeners.add(fn);
    return () => {
      this.stateListeners.delete(fn);
    };
  }

  getSnapshot = (): MidiSnapshot => this.snapshot;

  private set(patch: Partial<MidiSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    if (this.quiet) return;
    for (const fn of [...this.stateListeners]) fn();
  }

  setLatency(ms: number, persist = true) {
    const v = Math.max(0, Math.min(500, Math.round(ms)));
    if (persist) saveSettings({ latencyMs: v });
    this.set({ latencyMs: v });
  }

  /**
   * On page load: connect straight away only if permission was already granted (no prompt needed).
   * Otherwise stay 'idle' and wait for the user to press Connect piano, so the request comes from a click.
   * Firefox in particular only offers its add-on permission prompt reliably from a user action.
   */
  async autoInit(): Promise<void> {
    if (!isWebMidiSupported()) return this.init();
    if (this.snapshot.status !== 'idle') return;
    if (!isFirefox() || (await midiPermissionGranted())) return this.init();
  }

  /** Request MIDI access (idempotent). Never throws; check snapshot.status. Call from a click handler when possible. */
  init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInit();
    return this.initPromise;
  }

  private async doInit() {
    if (!isWebMidiSupported()) {
      this.set({ status: 'unsupported', error: 'This browser has no Web MIDI (Safari does not support it). Plug the piano into a computer and link this device to it, or use Chrome, Edge or Firefox 108+.' });
      return;
    }
    this.set({ status: 'pending', error: undefined });
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
    } catch (err) {
      console.warn('requestMIDIAccess failed', err);
      const { denied, message } = midiFailureHelp(err);
      this.set({ status: denied ? 'denied' : 'error', error: message });
      this.initPromise = undefined; // allow retry
      return;
    }
    this.access.onstatechange = () => this.refresh();
    this.set({ status: 'ready' });
    this.refresh();
  }

  private listInputs(): MIDIInput[] {
    const out: MIDIInput[] = [];
    this.access?.inputs.forEach((i) => out.push(i));
    return out;
  }

  /**
   * Fresh MIDIAccess: drop the old one, re-scan and re-attach. Use after a piano sleep/wake that left the app deaf.
   * In Chrome/Edge this also rescues stale ports; Firefox may still need a restart to see a re-woken device.
   */
  async reconnect(): Promise<void> {
    await this.renewing;
    const old = this.attached;
    this.forgetPorts();
    this.detach();
    // Without closing it, the browser keeps the old (perhaps dead) connection to the piano and hands it out again.
    await within(old?.close?.(), CLOSE_WAIT_MS);
    this.access = undefined;
    this.initPromise = undefined;
    this.needsRebind = false;
    await this.init();
  }

  private forgetPorts() {
    if (this.access) this.access.onstatechange = null;
    for (const p of this.seenPorts) p.onstatechange = null;
    this.seenPorts.clear();
  }

  /**
   * After a while without notes: open the piano anew, unnoticed. A piano that went to sleep and woke up can look
   * connected while nothing it sends arrives, and the browser gives no sign of it.
   */
  renewIfQuiet(): Promise<void> {
    this.renewing ??= this.renew().finally(() => {
      this.renewing = undefined;
    });
    return this.renewing;
  }

  private async renew() {
    const old = this.attached;
    const isQuiet = () => performance.now() - this.lastMessageMs >= (this.held.size ? DEAD_MS : QUIET_MS);
    if (!old || this.snapshot.status !== 'ready' || !isQuiet()) return;
    let access = this.access;
    // Fresh access also gives a fresh list of devices. Firefox might prompt for it, so there only when it is sure not to.
    if (!isFirefox() || (await midiPermissionGranted())) {
      try {
        access = await navigator.requestMIDIAccess({ sysex: false });
      } catch {
        // go on with the access we have
      }
    }
    if (!access) return;
    const renewed = access;
    if (this.attached !== old || !isQuiet()) return;
    this.quiet = true;
    try {
      this.forgetPorts();
      this.detach();
      await within(old.close?.(), CLOSE_WAIT_MS);
      this.access = renewed;
      renewed.onstatechange = () => this.refresh();
      this.refresh();
      await within((this.attached as MIDIInput | undefined)?.open?.(), CLOSE_WAIT_MS);
      this.refresh();
    } finally {
      this.quiet = false;
      this.set({});
    }
  }

  /** Only the tab in use holds the piano (see core/activeTab). */
  followTab(tab: ActiveTab): () => void {
    const update = (owns: boolean) => {
      if (owns && this.released) {
        this.released = false;
        void this.reconnect();
      } else if (!owns && this.snapshot.status === 'ready' && !this.snapshot.remote && !this.released) {
        this.released = true;
        const port = this.attached;
        this.forgetPorts();
        this.detach();
        void within(port?.close?.(), CLOSE_WAIT_MS);
        this.set({ connected: false });
      }
    };
    return tab.onChange(update);
  }

  private static portUp = (i: MIDIInput) => i.state === 'connected' && i.connection !== 'closed';

  private hintFor(connected: boolean): string | undefined {
    const { selectedId, selectedName } = this.snapshot;
    if (connected || (!selectedId && !selectedName)) return undefined;
    const name = selectedName ?? 'The piano';
    if (this.openFailed) return `${name} is there but could not be opened. Another program or browser may be using it: close that, then press Reconnect.`;
    if (isFirefox()) {
      return `${name} is not visible. If the piano went to sleep or was switched off and on, Firefox cannot see it again until Firefox is restarted: switch the piano on, quit Firefox completely (all windows) and reopen this page. Chrome or Edge reconnect automatically. You can also press Reconnect.`;
    }
    return `${name} is not connected. Switch it on or re-plug the USB cable; Chrome and Edge reconnect automatically. If nothing happens, press Reconnect.`;
  }

  /** Re-scan devices; re-attach the remembered device if it (re)appeared. */
  private refresh() {
    const inputs = this.listInputs();
    // Per-port events (state and connection changes), in case MIDIAccess misses them.
    for (const i of inputs) {
      if (!this.seenPorts.has(i)) {
        this.seenPorts.add(i);
        i.onstatechange = () => this.refresh();
      }
    }
    const infos = inputs.map((i) => ({ id: i.id, name: i.name ?? 'MIDI input', manufacturer: i.manufacturer ?? undefined, connected: i.state === 'connected' }));
    const { selectedId, selectedName } = this.snapshot;
    // Prefer exact id, then same name (ids can change after replug on some platforms), then the only device.
    let want = inputs.find((i) => i.id === selectedId && i.state === 'connected')
      ?? inputs.find((i) => selectedName && i.name === selectedName && i.state === 'connected');
    if (!want && !selectedId && !selectedName) {
      const connected = inputs.filter((i) => i.state === 'connected');
      if (connected.length === 1) want = connected[0];
    }
    // The attached port going away (or closing) means the handler may be dead: force a full re-bind when it is back.
    if (this.attached && !MidiManager.portUp(this.attached)) this.needsRebind = true;
    if (want && (want !== this.attached || this.needsRebind)) {
      this.needsRebind = false;
      this.attach(want, !selectedId && !selectedName);
    }
    if (this.attached && this.attached.state !== 'connected') this.detach();
    const connected = !!this.attached && !this.openFailed && MidiManager.portUp(this.attached);
    this.set({ inputs: infos, connected, deviceHint: this.hintFor(connected) });
  }

  private attach(input: MIDIInput, remember: boolean) {
    this.detach();
    this.attached = input;
    input.onmidimessage = (e: MIDIMessageEvent) => {
      if (!e.data) return;
      this.lastMessageMs = performance.now();
      const raw = e.timeStamp > 0 ? e.timeStamp : performance.now();
      const ev = parseMidiMessage(e.data, raw, this.snapshot.latencyMs);
      if (!ev) return;
      if (ev.type === 'noteon') this.held.add(ev.note.pitch);
      else if (ev.type === 'noteoff') this.held.delete(ev.pitch);
      this.bus.emit(ev);
    };
    // Opening is implicit when setting onmidimessage, but be explicit (Firefox, and ports that were closed by a sleep).
    this.openFailed = false;
    try {
      input.open?.()?.then(
        () => this.attached === input && this.refresh(),
        () => {
          if (this.attached !== input) return;
          this.openFailed = true;
          this.refresh();
        },
      );
    } catch {
      /* ignore */
    }
    if (remember) saveSettings({ midiInputId: input.id, midiInputName: input.name ?? undefined });
    this.set({ selectedId: input.id, selectedName: input.name ?? undefined, connected: MidiManager.portUp(input) });
  }

  private detach() {
    if (this.attached) this.attached.onmidimessage = null;
    this.attached = undefined;
    // The port can no longer send its note-offs: release whatever is still down.
    const rawMs = performance.now();
    const pitches = [...this.held];
    this.held.clear();
    for (const pitch of pitches) this.bus.emit({ type: 'noteoff', pitch, ms: rawMs - this.snapshot.latencyMs, rawMs, source: 'midi' });
  }

  /** Choose an input by id (persisted). Pass undefined to disconnect. */
  select(id: string | undefined) {
    if (!id) {
      this.detach();
      saveSettings({ midiInputId: undefined, midiInputName: undefined });
      this.set({ selectedId: undefined, selectedName: undefined, connected: false });
      return;
    }
    const input = this.listInputs().find((i) => i.id === id);
    if (!input) return;
    saveSettings({ midiInputId: input.id, midiInputName: input.name ?? undefined });
    this.set({ selectedId: input.id, selectedName: input.name ?? undefined });
    this.attach(input, false);
    this.refresh();
  }

  /** The link to a computer changed. Undefined: not linked. */
  setRemote(remote: RemotePiano | undefined) {
    const live = remote?.state === 'connected' && remote.pianoConnected;
    if (!live) {
      // No more note-offs will come: release whatever is still down.
      for (const pitch of [...this.remoteHeld]) this.receiveRemote({ type: 'noteoff', pitch }, performance.now());
    }
    this.set({ remote });
  }

  /** A note from the linked computer; `rawMs` is already on this device's clock. */
  receiveRemote(e: RemoteInput, rawMs: number) {
    const ms = rawMs - this.snapshot.latencyMs;
    const source = 'remote';
    if (e.type === 'noteon') {
      this.remoteHeld.add(e.pitch);
      this.bus.emit({ type: 'noteon', note: { pitch: e.pitch, velocity: e.velocity, onMs: ms }, rawMs, source });
    } else if (e.type === 'noteoff') {
      this.remoteHeld.delete(e.pitch);
      this.bus.emit({ type: 'noteoff', pitch: e.pitch, ms, rawMs, source });
    } else {
      this.bus.emit({ type: 'pedal', down: e.value >= 64, value: e.value, ms, rawMs, source });
    }
  }

  setKeyboardEnabled(on: boolean) {
    if (on && !this.detachKeyboard && typeof window !== 'undefined') {
      this.detachKeyboard = attachKeyboardFallback(this.bus, { onOctaveChange: (o) => this.set({ keyboardOctave: o }) });
    } else if (!on && this.detachKeyboard) {
      this.detachKeyboard();
      this.detachKeyboard = undefined;
      this.set({ keyboardOctave: 0 }); // the next attach starts at octave 0 again
    }
    this.set({ keyboardEnabled: on });
  }
}

let singleton: MidiManager | undefined;
/** The app-wide MIDI manager (created lazily). */
export function getMidi(): MidiManager {
  singleton ??= new MidiManager();
  return singleton;
}

/** Subscribe to the app-wide input stream (MIDI + keyboard fallback). Returns unsubscribe. */
export function subscribe(fn: InputListener): () => void {
  return getMidi().subscribe(fn);
}
