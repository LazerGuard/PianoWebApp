// Computer-keyboard fallback: lets the app be tried without a piano.
// Home row plays C4..C5 (A W S E D F T G Y H U J K), Z / X shift an octave down / up.
import type { InputBus, InputEvent } from './events';

export const KEY_TO_SEMITONE: Record<string, number> = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6,
  KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14,
};

export type KeyboardFallbackOptions = {
  getLatencyMs?: () => number; // normally 0 for keyboard; kept for symmetry
  baseNote?: number; // default 60 (C4)
  velocity?: number;
  target?: Window | HTMLElement;
  onOctaveChange?: (octaveShift: number) => void;
};

function isTypingTarget(t: EventTarget | null): boolean {
  if (!t || typeof (t as HTMLElement).tagName !== 'string') return false;
  const el = t as HTMLElement;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['range', 'checkbox', 'radio', 'button', 'submit'].includes(type);
  }
  return false;
}

/** Attach keyboard listeners that feed `bus`. Returns a detach function. */
export function attachKeyboardFallback(bus: InputBus, opts: KeyboardFallbackOptions = {}): () => void {
  const target = opts.target ?? window;
  const base = opts.baseNote ?? 60;
  const latency = () => opts.getLatencyMs?.() ?? 0;
  let octave = 0;
  const held = new Map<string, number>(); // code -> pitch sounding

  const down = (ev: Event) => {
    const e = ev as KeyboardEvent;
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
    const raw = e.timeStamp > 0 ? e.timeStamp : performance.now();
    if (e.code === 'KeyZ' || e.code === 'KeyX') {
      octave = Math.max(-3, Math.min(3, octave + (e.code === 'KeyZ' ? -1 : 1)));
      opts.onOctaveChange?.(octave);
      e.preventDefault();
      return;
    }
    const semi = KEY_TO_SEMITONE[e.code];
    if (semi === undefined || held.has(e.code)) return;
    const pitch = Math.max(21, Math.min(108, base + octave * 12 + semi));
    held.set(e.code, pitch);
    e.preventDefault();
    const ev2: InputEvent = { type: 'noteon', note: { pitch, velocity: opts.velocity ?? 80, onMs: raw - latency() }, rawMs: raw, source: 'keyboard' };
    bus.emit(ev2);
  };
  const up = (ev: Event) => {
    const e = ev as KeyboardEvent;
    const pitch = held.get(e.code);
    if (pitch === undefined) return;
    held.delete(e.code);
    const raw = e.timeStamp > 0 ? e.timeStamp : performance.now();
    bus.emit({ type: 'noteoff', pitch, ms: raw - latency(), rawMs: raw, source: 'keyboard' });
  };
  const blur = () => {
    const now = performance.now();
    for (const pitch of held.values()) bus.emit({ type: 'noteoff', pitch, ms: now, rawMs: now, source: 'keyboard' });
    held.clear();
  };
  target.addEventListener('keydown', down);
  target.addEventListener('keyup', up);
  window.addEventListener('blur', blur);
  return () => {
    target.removeEventListener('keydown', down);
    target.removeEventListener('keyup', up);
    window.removeEventListener('blur', blur);
    blur();
  };
}
