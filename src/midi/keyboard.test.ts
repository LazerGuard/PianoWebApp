// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { InputBus, type InputEvent } from './events';
import { attachKeyboardFallback } from './keyboard';

describe('computer keyboard fallback', () => {
  it('maps keys to C4.. and shifts octaves with Z/X', () => {
    const bus = new InputBus();
    const got: InputEvent[] = [];
    bus.subscribe((e) => got.push(e));
    const detach = attachKeyboardFallback(bus);
    const key = (type: string, code: string, repeat = false) => window.dispatchEvent(new KeyboardEvent(type, { code, repeat }));
    key('keydown', 'KeyA');
    key('keydown', 'KeyA', true);
    key('keyup', 'KeyA');
    key('keydown', 'KeyX');
    key('keydown', 'KeyK');
    key('keyup', 'KeyK');
    detach();
    key('keydown', 'KeyS');
    expect(got.map((e) => (e.type === 'noteon' ? `on${e.note.pitch}` : e.type === 'noteoff' ? `off${e.pitch}` : 'pedal'))).toEqual(['on60', 'off60', 'on84', 'off84']);
  });
});
