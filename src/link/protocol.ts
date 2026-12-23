// Messages between the computer (which has the piano) and a linked device such as an iPad, the pairing code,
// and the clock sync that puts the computer's note times on this device's clock.

/** What the computer sends. `at` is performance.now() on the computer. */
export type HostMessage =
  | { t: 'hello'; piano?: string; connected: boolean }
  | { t: 'on'; p: number; v: number; at: number }
  | { t: 'off'; p: number; at: number }
  | { t: 'pedal'; v: number; at: number }
  | { t: 'pong'; id: number; at: number };
/** What the linked device sends. */
export type ReceiverMessage = { t: 'ping'; id: number } | { t: 'reconnect' };

const isMidi = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 127;
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Checks a message from the other side; anything unexpected is dropped. */
export function parseHostMessage(x: unknown): HostMessage | undefined {
  if (typeof x !== 'object' || x === null) return undefined;
  const m = x as Record<string, unknown>;
  switch (m.t) {
    case 'hello':
      return { t: 'hello', connected: m.connected === true, ...(typeof m.piano === 'string' ? { piano: m.piano.slice(0, 80) } : {}) };
    case 'on':
      return isMidi(m.p) && isMidi(m.v) && isNum(m.at) ? { t: 'on', p: m.p, v: m.v, at: m.at } : undefined;
    case 'off':
      return isMidi(m.p) && isNum(m.at) ? { t: 'off', p: m.p, at: m.at } : undefined;
    case 'pedal':
      return isMidi(m.v) && isNum(m.at) ? { t: 'pedal', v: m.v, at: m.at } : undefined;
    case 'pong':
      return isNum(m.id) && isNum(m.at) ? { t: 'pong', id: m.id, at: m.at } : undefined;
    default:
      return undefined;
  }
}

export function parseReceiverMessage(x: unknown): ReceiverMessage | undefined {
  if (typeof x !== 'object' || x === null) return undefined;
  const m = x as Record<string, unknown>;
  if (m.t === 'reconnect') return { t: 'reconnect' };
  return m.t === 'ping' && isNum(m.id) ? { t: 'ping', id: m.id } : undefined;
}

// No 0/O, 1/I/L: the code may be typed by hand.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 8;

export function newCode(): string {
  let out = '';
  while (out.length < CODE_LENGTH) {
    const [b] = crypto.getRandomValues(new Uint8Array(1));
    if (b < 256 - (256 % ALPHABET.length)) out += ALPHABET[b % ALPHABET.length]; // no modulo bias
  }
  return out;
}

/** Accepts a code as typed (any case, spaces, dashes). Undefined when it cannot be a code. */
export function normaliseCode(input: string): string | undefined {
  const c = input.toUpperCase().replace(/[\s-]/g, '');
  return c.length === CODE_LENGTH && [...c].every((ch) => ALPHABET.includes(ch)) ? c : undefined;
}

export const formatCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

/** Older than this, a note time is taken to be a clock error rather than a Wi-Fi delay. */
const MAX_DELAY_MS = 3000;
const SAMPLES = 30;

/**
 * Difference between the computer's clock and this one, from ping round trips. The quickest recent round trip
 * is the most accurate, so a slow moment on the Wi-Fi does not shift the notes.
 */
export class ClockSync {
  private samples: { rtt: number; offset: number }[] = [];

  add(sentMs: number, hostMs: number, receivedMs: number) {
    const rtt = receivedMs - sentMs;
    if (rtt < 0) return;
    this.samples.push({ rtt, offset: hostMs - (sentMs + receivedMs) / 2 });
    if (this.samples.length > SAMPLES) this.samples.shift();
  }

  private get best() {
    return this.samples.length ? this.samples.reduce((a, b) => (b.rtt <= a.rtt ? b : a)) : undefined;
  }

  /** Typical recent round trip (median), for display. */
  get rttMs(): number | undefined {
    if (!this.samples.length) return undefined;
    const recent = this.samples.slice(-5).map((s) => s.rtt).sort((a, b) => a - b);
    return recent[recent.length >> 1];
  }

  /** A quick round trip has been measured, so note times can be trusted. */
  get settled(): boolean {
    return (this.best?.rtt ?? Infinity) < 60;
  }

  /** The computer's time `hostMs` on this device's clock: never in the future, and `nowMs` when it cannot be right. */
  toLocal(hostMs: number, nowMs: number): number {
    const b = this.best;
    if (!b) return nowMs;
    const local = hostMs - b.offset;
    return local > nowMs || nowMs - local > MAX_DELAY_MS ? nowMs : local;
  }
}
