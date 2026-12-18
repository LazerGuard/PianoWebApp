// Web MIDI input: device listing, remembered device, auto-reconnect, latency-corrected events.
import { loadSettings, saveSettings } from '../core/settings';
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

export type MidiSnapshot = {
  status: MidiStatus;
  error?: string;
  inputs: MidiInputInfo[];
  selectedId?: string;
  selectedName?: string;
  connected: boolean; // selected device is present and open
  keyboardEnabled: boolean;
  keyboardOctave: number;
  latencyMs: number;
};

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

export class MidiManager {
  readonly bus = new InputBus();
  private access?: MIDIAccess;
  private attached?: MIDIInput;
  private snapshot: MidiSnapshot;
  private stateListeners = new Set<() => void>();
  private detachKeyboard?: () => void;
  private initPromise?: Promise<void>;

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
      this.set({ status: 'unsupported', error: 'This browser has no Web MIDI (Safari does not support it). Use Chrome, Edge or Firefox 108+, or play with the computer keyboard.' });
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

  /** Re-scan devices; re-attach the remembered device if it (re)appeared. */
  private refresh() {
    const inputs = this.listInputs();
    const infos = inputs.map((i) => ({ id: i.id, name: i.name ?? 'MIDI input', manufacturer: i.manufacturer ?? undefined, connected: i.state === 'connected' }));
    const { selectedId, selectedName } = this.snapshot;
    // Prefer exact id, then same name (ids can change after replug on some platforms), then the only device.
    let want = inputs.find((i) => i.id === selectedId && i.state === 'connected')
      ?? inputs.find((i) => selectedName && i.name === selectedName && i.state === 'connected');
    if (!want && !selectedId && !selectedName) {
      const connected = inputs.filter((i) => i.state === 'connected');
      if (connected.length === 1) want = connected[0];
    }
    if (want && want !== this.attached) this.attach(want, !selectedId && !selectedName);
    if (this.attached && this.attached.state !== 'connected') this.detach();
    this.set({ inputs: infos, connected: !!this.attached && this.attached.state === 'connected' });
  }

  private attach(input: MIDIInput, remember: boolean) {
    this.detach();
    this.attached = input;
    input.onmidimessage = (e: MIDIMessageEvent) => {
      if (!e.data) return;
      const raw = e.timeStamp > 0 ? e.timeStamp : performance.now();
      const ev = parseMidiMessage(e.data, raw, this.snapshot.latencyMs);
      if (ev) this.bus.emit(ev);
    };
    // Opening is implicit when setting onmidimessage, but be explicit for Firefox.
    input.open?.().catch(() => undefined);
    if (remember) saveSettings({ midiInputId: input.id, midiInputName: input.name ?? undefined });
    this.set({ selectedId: input.id, selectedName: input.name ?? undefined, connected: input.state === 'connected' });
  }

  private detach() {
    if (this.attached) this.attached.onmidimessage = null;
    this.attached = undefined;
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

  setKeyboardEnabled(on: boolean) {
    if (on && !this.detachKeyboard && typeof window !== 'undefined') {
      this.detachKeyboard = attachKeyboardFallback(this.bus, { onOctaveChange: (o) => this.set({ keyboardOctave: o }) });
    } else if (!on && this.detachKeyboard) {
      this.detachKeyboard();
      this.detachKeyboard = undefined;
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
