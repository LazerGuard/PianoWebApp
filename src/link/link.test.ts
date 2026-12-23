// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { InputEvent } from '../midi/events';
import { MidiManager, pianoLive } from '../midi/midiInput';
import { toMessage } from './host';
import { ClockSync, formatCode, newCode, normaliseCode, parseHostMessage, parseReceiverMessage } from './protocol';

beforeEach(() => localStorage.clear());

describe('pairing code', () => {
  it('survives being typed by hand', () => {
    for (let i = 0; i < 50; i++) {
      const c = newCode();
      expect(normaliseCode(c)).toBe(c);
      expect(normaliseCode(` ${formatCode(c).toLowerCase()} `)).toBe(c);
    }
  });
  it('refuses what cannot be a code', () => {
    for (const s of ['', 'ABCD-234', 'ABCD-23456', 'ABCD-0O1I', 'ABCD/2345']) expect(normaliseCode(s)).toBeUndefined();
  });
});

describe('messages', () => {
  it('drops anything malformed', () => {
    for (const x of [null, 'on', {}, { t: 'on', p: 200, v: 1, at: 1 }, { t: 'on', p: 60, v: 80, at: NaN }, { t: 'on', p: 60, v: 80 }, { t: 'off', p: 1.5, at: 1 }, { t: 'pedal', v: -1, at: 1 }]) {
      expect(parseHostMessage(x)).toBeUndefined();
    }
    expect(parseReceiverMessage({ t: 'on', p: 60 })).toBeUndefined();
  });
  it('carries notes with the uncorrected time, and never sends linked notes on', () => {
    const on: InputEvent = { type: 'noteon', note: { pitch: 60, velocity: 90, onMs: 970 }, rawMs: 1000, source: 'midi' };
    expect(parseHostMessage(toMessage(on))).toEqual({ t: 'on', p: 60, v: 90, at: 1000 });
    expect(toMessage({ ...on, source: 'remote' })).toBeUndefined();
  });
});

describe('ClockSync', () => {
  it('uses the quickest round trip, so a slow one does not shift the notes', () => {
    const c = new ClockSync();
    // the computer's clock is 5000 ms ahead
    c.add(100, 5102, 104);
    c.add(200, 5390, 400); // a hiccup on the way there
    expect(c.toLocal(6000, 1010)).toBe(1000);
    // the note itself was held up for 150 ms: its time stays right
    expect(c.toLocal(6000, 1150)).toBe(1000);
  });
  it('falls back to the arrival time', () => {
    const c = new ClockSync();
    expect(c.toLocal(123456, 50)).toBe(50); // nothing measured yet
    c.add(0, 1001, 2);
    expect(c.toLocal(1100, 90)).toBe(90); // would be in the future
    expect(c.toLocal(1100, 9000)).toBe(9000); // impossibly old: the clocks changed
  });
});

describe('linked piano in the MIDI manager', () => {
  const setup = () => {
    const m = new MidiManager();
    const got: InputEvent[] = [];
    m.subscribe((e) => got.push(e));
    return { m, got };
  };
  it("applies this device's latency and marks the source", () => {
    const { m, got } = setup();
    m.setLatency(30);
    m.setRemote({ state: 'connected', piano: 'Yamaha', pianoConnected: true });
    expect(pianoLive(m.getSnapshot())).toBe(true);
    m.receiveRemote({ type: 'noteon', pitch: 60, velocity: 80 }, 1000);
    m.receiveRemote({ type: 'pedal', value: 127 }, 1010);
    expect(got).toEqual([
      { type: 'noteon', note: { pitch: 60, velocity: 80, onMs: 970 }, rawMs: 1000, source: 'remote' },
      { type: 'pedal', down: true, value: 127, ms: 980, rawMs: 1010, source: 'remote' },
    ]);
  });
  it('releases held keys when the link or the piano goes away', () => {
    const { m, got } = setup();
    m.setRemote({ state: 'connected', pianoConnected: true });
    m.receiveRemote({ type: 'noteon', pitch: 60, velocity: 80 }, 1);
    m.receiveRemote({ type: 'noteon', pitch: 64, velocity: 80 }, 1);
    m.receiveRemote({ type: 'noteoff', pitch: 60 }, 2);
    m.setRemote({ state: 'connecting' });
    expect(got.filter((e) => e.type === 'noteoff').map((e) => e.type === 'noteoff' && e.pitch)).toEqual([60, 64]);
    m.setRemote(undefined);
    expect(got).toHaveLength(4);
  });
});
