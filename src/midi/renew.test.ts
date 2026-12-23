// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActiveTab } from '../core/activeTab';
import type { InputEvent } from './events';
import { MidiManager } from './midiInput';

/** The piano, as the browser holds it: once it has slept, nothing arrives until every page has closed the port. */
class Piano {
  opened = new Set<Port>();
  deaf = false;
  play(pitch: number) {
    if (!this.deaf) for (const p of this.opened) p.onmidimessage?.({ data: new Uint8Array([0x90, pitch, 90]), timeStamp: performance.now() });
  }
}
class Port {
  id = 'y';
  name = 'Digital Piano';
  state = 'connected';
  connection = 'closed';
  onmidimessage: ((e: unknown) => void) | null = null;
  onstatechange: (() => void) | null = null;
  piano: Piano;
  busy = false;
  constructor(piano: Piano) {
    this.piano = piano;
  }
  async open() {
    if (this.busy) throw new DOMException('in use', 'InvalidAccessError');
    this.connection = 'open';
    this.piano.opened.add(this);
    return this;
  }
  async close() {
    this.connection = 'closed';
    this.piano.opened.delete(this);
    if (!this.piano.opened.size) this.piano.deaf = false;
    return this;
  }
}
let now = 0;
const managers = (piano: Piano, change?: (p: Port) => void) => {
  const req = vi.fn(async () => {
    const p = new Port(piano);
    change?.(p);
    return { inputs: new Map([['y', p]]), onstatechange: null };
  });
  Object.defineProperty(navigator, 'requestMIDIAccess', { value: req, configurable: true });
  const m = new MidiManager();
  const got: number[] = [];
  m.subscribe((e: InputEvent) => e.type === 'noteon' && got.push(e.note.pitch));
  return { m, got, req };
};
beforeEach(() => {
  localStorage.clear();
  now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  Object.defineProperty(navigator, 'userAgent', { value: 'Chrome/140', configurable: true });
});
afterEach(() => vi.restoreAllMocks());
const settle = () => new Promise((r) => setTimeout(r, 5));

describe('a piano that looks connected but is not heard', () => {
  it('is opened anew after a silence, without a flicker', async () => {
    const piano = new Piano();
    const { m, got } = managers(piano);
    await m.init();
    await settle();
    piano.play(60);
    piano.deaf = true;
    piano.play(61);
    expect(m.getSnapshot().connected).toBe(true); // this is what made it so puzzling
    now += 130_000; // the release of the first key was lost as well
    const seen: boolean[] = [];
    m.onChange(() => seen.push(m.getSnapshot().connected));
    await m.renewIfQuiet();
    piano.play(62);
    expect(got).toEqual([60, 62]);
    expect(piano.opened.size).toBe(1);
    expect(seen.every(Boolean)).toBe(true);
  });
  it('also works in Firefox without asking for access again', async () => {
    const piano = new Piano();
    const { m, got, req } = managers(piano);
    await m.init();
    await settle();
    Object.defineProperty(navigator, 'userAgent', { value: 'Firefox/140', configurable: true });
    piano.deaf = true;
    now += 60_000;
    await m.renewIfQuiet();
    piano.play(62);
    expect(got).toEqual([62]);
    expect(req).toHaveBeenCalledTimes(1);
  });
  it('is left alone while it is being played or a key is held', async () => {
    const piano = new Piano();
    const { m, req } = managers(piano);
    await m.init();
    await settle();
    piano.play(60);
    now += 5000;
    await m.renewIfQuiet();
    now += 60_000; // still held
    await m.renewIfQuiet();
    expect(req).toHaveBeenCalledTimes(1);
  });
  it('comes back with Reconnect, which closes the old port first', async () => {
    const piano = new Piano();
    const { m, got } = managers(piano);
    await m.init();
    await settle();
    piano.deaf = true;
    await m.reconnect();
    await settle();
    piano.play(62);
    expect(got).toEqual([62]);
  });
  it('is not called connected when it could not be opened', async () => {
    const { m } = managers(new Piano(), (p) => {
      p.busy = true;
      p.connection = 'pending';
    });
    await m.init();
    await settle();
    expect(m.getSnapshot().connected).toBe(false);
    expect(m.getSnapshot().deviceHint).toMatch(/could not be opened/);
  });
});

describe('two tabs', () => {
  it('the tab opened last gets the piano; the other one takes it back when it is used again', async () => {
    const piano = new Piano();
    const a = managers(piano);
    const tabA = new ActiveTab('t');
    a.m.followTab(tabA);
    await a.m.init();
    await settle();
    const b = managers(piano);
    const tabB = new ActiveTab('t');
    b.m.followTab(tabB);
    await b.m.init();
    await new Promise((r) => setTimeout(r, 30));
    expect([tabA.owns, tabB.owns]).toEqual([false, true]);
    piano.play(60);
    expect([a.got, b.got]).toEqual([[], [60]]);
    tabA.claim();
    await new Promise((r) => setTimeout(r, 30));
    piano.play(62);
    expect([a.got, b.got]).toEqual([[62], [60]]);
  });
});
