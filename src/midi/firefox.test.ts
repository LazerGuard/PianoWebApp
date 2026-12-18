// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MidiManager, midiFailureHelp } from './midiInput';

const setUA = (ua: string) => Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
afterEach(() => vi.restoreAllMocks());

describe('Firefox MIDI handling', () => {
  it('does not request MIDI on page load in Firefox until the user clicks Connect', async () => {
    setUA('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0');
    const req = vi.fn().mockResolvedValue({ inputs: new Map(), onstatechange: null });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: req, configurable: true });
    const m = new MidiManager();
    await m.autoInit();
    expect(req).not.toHaveBeenCalled();
    expect(m.getSnapshot().status).toBe('idle');
    await m.init();
    expect(req).toHaveBeenCalledTimes(1);
    expect(m.getSnapshot().status).toBe('ready');
  });

  it('requests MIDI on page load in Chrome', async () => {
    setUA('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36');
    const req = vi.fn().mockResolvedValue({ inputs: new Map(), onstatechange: null });
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: req, configurable: true });
    await new MidiManager().autoInit();
    expect(req).toHaveBeenCalledTimes(1);
  });

  it('explains the Firefox restart fix when access fails', () => {
    setUA('Mozilla/5.0 Firefox/133.0');
    const h = midiFailureHelp(new DOMException('WebMIDI requires a site permission add-on to activate', 'SecurityError'));
    expect(h.denied).toBe(true);
    expect(h.message).toMatch(/quit Firefox completely/);
  });
});
