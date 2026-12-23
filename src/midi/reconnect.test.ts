// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MidiManager } from './midiInput';
import type { InputEvent } from './events';

class FakeInput {
  onmidimessage: ((e: unknown) => void) | null = null;
  onstatechange: (() => void) | null = null;
  state: 'connected' | 'disconnected' = 'connected';
  connection: 'open' | 'closed' | 'pending' = 'open';
  open = vi.fn(async () => this);
  id: string;
  name: string;
  constructor(id: string, name: string) {
    this.id = id;
    this.name = name;
  }
  play(pitch = 60) {
    this.onmidimessage?.({ data: new Uint8Array([0x90, pitch, 90]), timeStamp: 1 });
  }
}
class FakeAccess {
  inputs = new Map<string, FakeInput>();
  onstatechange: (() => void) | null = null;
  add(i: FakeInput) {
    this.inputs.set(i.id, i);
    this.onstatechange?.();
  }
  fire() {
    this.onstatechange?.();
  }
}

function setup(access: FakeAccess) {
  Object.defineProperty(navigator, 'userAgent', { value: 'Chrome/131', configurable: true });
  const req = vi.fn().mockResolvedValue(access);
  Object.defineProperty(navigator, 'requestMIDIAccess', { value: req, configurable: true });
  const m = new MidiManager();
  const got: InputEvent[] = [];
  m.subscribe((e) => got.push(e));
  return { m, got, req };
}

beforeEach(() => localStorage.clear());

describe('MIDI sleep/wake reconnect', () => {
  it('same object disconnects and reconnects: notes flow again, connected tracks state', async () => {
    const acc = new FakeAccess();
    const p = new FakeInput('a', 'Yamaha P-125');
    acc.inputs.set('a', p);
    const { m, got } = setup(acc);
    await m.init();
    expect(m.getSnapshot().connected).toBe(true);
    p.play();
    expect(got).toHaveLength(1);

    p.state = 'disconnected';
    p.connection = 'closed';
    p.onmidimessage = null; // browser drops the dead binding
    acc.fire();
    expect(m.getSnapshot().connected).toBe(false);
    expect(m.getSnapshot().deviceHint).toMatch(/not connected/);

    p.state = 'connected';
    p.connection = 'pending';
    p.onstatechange?.();
    expect(p.onmidimessage).toBeTruthy();
    expect(p.open).toHaveBeenCalledTimes(2);
    p.play();
    expect(got.filter((e) => e.type === 'noteon')).toHaveLength(2);
    expect(m.getSnapshot().connected).toBe(true);
    expect(m.getSnapshot().deviceHint).toBeUndefined();
  });

  it('a new object with the same id replaces the old one', async () => {
    const acc = new FakeAccess();
    const old = new FakeInput('a', 'Yamaha P-125');
    acc.inputs.set('a', old);
    const { m, got } = setup(acc);
    await m.init();
    old.state = 'disconnected';
    acc.fire();
    const fresh = new FakeInput('a', 'Yamaha P-125');
    acc.add(fresh);
    expect(old.onmidimessage).toBeNull();
    fresh.play();
    expect(got).toHaveLength(1);
  });

  it('a new object with a different id but the same name is re-bound', async () => {
    const acc = new FakeAccess();
    const old = new FakeInput('a', 'Yamaha P-125');
    acc.inputs.set('a', old);
    const { m, got } = setup(acc);
    await m.init();
    old.state = 'disconnected';
    acc.inputs.delete('a');
    acc.fire();
    expect(m.getSnapshot().connected).toBe(false);
    const fresh = new FakeInput('b', 'Yamaha P-125');
    acc.add(fresh);
    fresh.play();
    expect(got).toHaveLength(1);
    expect(m.getSnapshot().selectedId).toBe('b');
    expect(m.getSnapshot().connected).toBe(true);
  });

  it('reconnect() requests fresh access and binds to it', async () => {
    const acc1 = new FakeAccess();
    acc1.inputs.set('a', new FakeInput('a', 'Yamaha P-125'));
    const { m, got, req } = setup(acc1);
    await m.init();
    const acc2 = new FakeAccess();
    const p2 = new FakeInput('c', 'Yamaha P-125');
    acc2.inputs.set('c', p2);
    req.mockResolvedValue(acc2);
    await m.reconnect();
    expect(req).toHaveBeenCalledTimes(2);
    expect(acc1.onstatechange).toBeNull();
    p2.play();
    expect(got).toHaveLength(1);
    expect(m.getSnapshot().connected).toBe(true);
  });

  it('releases held notes on unplug and on deselect', async () => {
    const acc = new FakeAccess();
    const p = new FakeInput('a', 'Yamaha P-125');
    acc.inputs.set('a', p);
    const { m, got } = setup(acc);
    await m.init();
    const offs = () => got.flatMap((e) => (e.type === 'noteoff' ? [e.pitch] : []));
    p.play(60);
    p.play(64);
    p.onmidimessage?.({ data: new Uint8Array([0x80, 64, 0]), timeStamp: 2 });
    p.state = 'disconnected';
    acc.fire();
    expect(offs()).toEqual([64, 60]);
    p.state = 'connected';
    acc.fire();
    p.play(67);
    m.select(undefined);
    expect(offs()).toEqual([64, 60, 67]);
  });

  it('resets the keyboard octave when the computer keyboard is switched off', () => {
    const { m } = setup(new FakeAccess());
    m.setKeyboardEnabled(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX' }));
    expect(m.getSnapshot().keyboardOctave).toBe(1);
    m.setKeyboardEnabled(false);
    m.setKeyboardEnabled(true);
    expect(m.getSnapshot().keyboardOctave).toBe(0);
    m.setKeyboardEnabled(false);
  });

  it('explains the Firefox restart when the remembered piano vanishes', async () => {
    const acc = new FakeAccess();
    const p = new FakeInput('a', 'Yamaha P-125');
    acc.inputs.set('a', p);
    const { m } = setup(acc);
    await m.init();
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 Firefox/133.0', configurable: true });
    acc.inputs.clear();
    p.state = 'disconnected';
    acc.fire();
    expect(m.getSnapshot().deviceHint).toMatch(/Firefox/);
  });
});
