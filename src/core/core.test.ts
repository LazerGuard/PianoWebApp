import { describe, expect, it } from 'vitest';
import { groupChords, parsePitch, pitchName, songFromText } from './music';
import { synthPerformance } from './testing/synth';

describe('core music helpers', () => {
  it('parses pitch names', () => {
    expect(parsePitch('C4')).toBe(60);
    expect(parsePitch('Bb2')).toBe(46);
    expect(pitchName(61)).toBe('C#4');
  });
  it('builds a song from text', () => {
    const s = songFromText({ right: 'E4:1 E4:1 F4:1 G4:1 | C4+E4+G4:2 r:2', left: 'C3:4 | C3:4' });
    expect(s.measures).toHaveLength(2);
    expect(groupChords(s.notes)).toHaveLength(5);
    expect(s.notes.find((n) => n.pitch === 67 && n.onsetBeats === 4)?.measure).toBe(2);
  });
  it('synthesizes a clean performance', () => {
    const s = songFromText({ bpm: 120, right: 'C4:1 D4:1 E4:1 F4:1' });
    const p = synthPerformance(s, { startMs: 0 });
    expect(p.map((n) => Math.round(n.onMs))).toEqual([0, 500, 1000, 1500]);
  });
});
