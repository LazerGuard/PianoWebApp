import { describe, expect, it } from 'vitest';
import { computeLatencyOffset } from './calibration';
import { InputBus, parseMidiMessage, type InputEvent } from './events';

describe('MIDI message parsing', () => {
  it('decodes note-on with latency correction', () => {
    expect(parseMidiMessage([0x90, 60, 100], 1000, 30)).toEqual({ type: 'noteon', note: { pitch: 60, velocity: 100, onMs: 970 }, rawMs: 1000, source: 'midi' });
  });
  it('treats velocity-0 note-on and 0x8n as note-off, on any channel', () => {
    expect(parseMidiMessage([0x93, 64, 0], 500)).toMatchObject({ type: 'noteoff', pitch: 64, ms: 500 });
    expect(parseMidiMessage([0x81, 64, 40], 500, 10)).toMatchObject({ type: 'noteoff', pitch: 64, ms: 490 });
  });
  it('decodes sustain pedal and ignores other messages', () => {
    expect(parseMidiMessage([0xb0, 64, 127], 0)).toMatchObject({ type: 'pedal', down: true });
    expect(parseMidiMessage([0xb0, 64, 10], 0)).toMatchObject({ type: 'pedal', down: false });
    expect(parseMidiMessage([0xb0, 7, 100], 0)).toBeNull();
    expect(parseMidiMessage([0xf8], 0)).toBeNull();
    expect(parseMidiMessage([0xfe], 0)).toBeNull();
  });
});

describe('input bus', () => {
  it('subscribe returns unsubscribe', () => {
    const bus = new InputBus();
    const got: InputEvent[] = [];
    const off = bus.subscribe((e) => got.push(e));
    const e = parseMidiMessage([0x90, 60, 1], 0)!;
    bus.emit(e);
    off();
    bus.emit(e);
    expect(got).toHaveLength(1);
    expect(bus.size).toBe(0);
  });
});

describe('latency calibration', () => {
  it('takes the median tap offset, ignoring outliers and unrelated taps', () => {
    const clicks = [0, 600, 1200, 1800, 2400, 3000, 3600, 4200];
    const taps = [35, 640, 1230, 1838, 2440, 3290 /* outlier: the median ignores it */, 3640, 4235];
    const r = computeLatencyOffset(clicks, taps);
    expect(r.offsetMs).toBe(39);
    expect(r.samples).toHaveLength(8);
    expect(r.ok).toBe(true);
  });
  it('is not ok with too few taps', () => {
    expect(computeLatencyOffset([0, 500, 1000], [20]).ok).toBe(false);
  });
});
