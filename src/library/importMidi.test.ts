// @vitest-environment jsdom
import { Midi } from '@tonejs/midi';
import { describe, expect, it } from 'vitest';
import { mergeTies, parseMusicXml } from '../core/musicxml';
import { guessFifths, importMidiFile, quantizeBeats } from './importMidi';

const PPQ = 480;
const toBuffer = (m: Midi) => {
  const a = m.toArray();
  return a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength) as ArrayBuffer;
};

describe('quantizeBeats', () => {
  it('snaps to 16ths, or triplet 8ths when clearly closer', () => {
    expect(quantizeBeats(0.26)).toBe(0.25);
    expect(quantizeBeats(0.49)).toBe(0.5);
    expect(quantizeBeats(0.34)).toBeCloseTo(1 / 3);
    expect(quantizeBeats(0.3)).toBe(0.25);
    expect(quantizeBeats(1.65)).toBeCloseTo(5 / 3);
  });
});

describe('importMidiFile', () => {
  it('assigns hands by track average pitch and quantizes', () => {
    const m = new Midi();
    m.header.setTempo(90);
    m.header.timeSignatures.push({ ticks: 0, timeSignature: [3, 4] });
    m.header.update();
    const bass = m.addTrack();
    const melody = m.addTrack();
    // melody slightly off-grid
    [[72, 0, 1], [74, 1.02, 0.97], [76, 1.98, 1], [77, 3, 0.5], [79, 3.49, 0.26], [81, 3.76, 2.24]].forEach(([p, on, d]) =>
      melody.addNote({ midi: p, ticks: Math.round(on * PPQ), durationTicks: Math.round(d * PPQ) }));
    bass.addNote({ midi: 48, ticks: 0, durationTicks: 3 * PPQ });
    bass.addNote({ midi: 43, ticks: 3 * PPQ, durationTicks: 3 * PPQ });
    bass.addNote({ midi: 55, ticks: 3 * PPQ, durationTicks: 3 * PPQ });

    const song = importMidiFile(toBuffer(m), 'my_song.mid');
    expect(song.source).toBe('midi');
    expect(song.title).toBe('my song');
    expect(song.tempoBpm).toBe(90);
    expect(song.timeSig).toEqual([3, 4]);
    expect(song.measures.map((x) => [x.startBeats, x.lengthBeats])).toEqual([[0, 3], [3, 3]]);
    expect(song.notes.filter((n) => n.hand === 'R').map((n) => [n.pitch, n.onsetBeats, n.durationBeats])).toEqual([
      [72, 0, 1], [74, 1, 1], [76, 2, 1], [77, 3, 0.5], [79, 3.5, 0.25], [81, 3.75, 2.25],
    ]);
    expect(song.notes.filter((n) => n.hand === 'L').map((n) => n.pitch)).toEqual([48, 43, 55]);
    expect(song.notes.map((n) => n.id)).toEqual(song.notes.map((_, i) => `n${i}`));
    expect(song.notes.find((n) => n.pitch === 79)?.measure).toBe(2);

    // MusicXML is generated and parses back to the same notes.
    expect(song.musicXml).toContain('<score-partwise');
    const back = parseMusicXml(song.musicXml!);
    const fmt = (ns: typeof song.notes) => mergeTies(ns).map((n) => `${n.pitch}@${n.onsetBeats}/${n.durationBeats}${n.hand}`);
    expect(fmt(back.notes)).toEqual(fmt(song.notes));
  });

  it('splits a single track at middle C and handles triplets and notes over the barline', () => {
    const m = new Midi();
    const t = m.addTrack();
    [60, 64, 67].forEach((p, i) => t.addNote({ midi: p, ticks: Math.round((i * PPQ) / 3), durationTicks: Math.round(PPQ / 3) }));
    t.addNote({ midi: 59, ticks: 0, durationTicks: 6 * PPQ }); // crosses into bar 2
    const song = importMidiFile(toBuffer(m), 'x.midi');
    expect(song.tempoBpm).toBe(120);
    expect(song.timeSig).toEqual([4, 4]);
    expect(song.notes.filter((n) => n.hand === 'R').map((n) => n.pitch)).toEqual([60, 64, 67]);
    expect(song.notes.find((n) => n.pitch === 64)!.onsetBeats).toBeCloseTo(1 / 3);
    expect(song.notes.find((n) => n.pitch === 59)).toMatchObject({ hand: 'L', durationBeats: 6 });
    expect(song.measures).toHaveLength(2);
    const back = parseMusicXml(song.musicXml!);
    expect(back.notes.filter((n) => n.pitch === 59).map((n) => !!n.tiedFromPrevious)).toEqual([false, true]);
    expect(mergeTies(back.notes).find((n) => n.pitch === 59)?.durationBeats).toBe(6);
  });

  it('merges extra tracks into the closer hand and guesses a key signature', () => {
    // (@tonejs/midi cannot encode key signatures correctly, so the key is guessed from pitches here.)
    const m = new Midi();
    const hi = m.addTrack(); hi.addNote({ midi: 82, ticks: 0, durationTicks: PPQ });
    const mid = m.addTrack(); mid.addNote({ midi: 70, ticks: 0, durationTicks: PPQ });
    const lo = m.addTrack(); lo.addNote({ midi: 34, ticks: 0, durationTicks: PPQ });
    const song = importMidiFile(toBuffer(m), 'three.mid');
    expect(song.notes.map((n) => [n.pitch, n.hand])).toEqual([[34, 'L'], [70, 'R'], [82, 'R']]);
    expect(song.key).toBe('F major');
    expect(song.musicXml).toContain('<fifths>-1</fifths>');
    expect(song.musicXml).toContain('<step>B</step><alter>-1</alter>');
  });

  it('rejects garbage and empty files', () => {
    expect(() => importMidiFile(new TextEncoder().encode('nope').buffer as ArrayBuffer, 'bad.mid')).toThrow(/not a valid MIDI/);
    expect(() => importMidiFile(toBuffer(new Midi()), 'empty.mid')).toThrow(/no playable notes/);
  });

  it('guesses a key from pitches', () => {
    expect(guessFifths([67, 69, 71, 72, 74, 76, 78, 79])).toBe(1); // G major scale
    expect(guessFifths([60, 62, 64, 65, 67])).toBe(0);
  });
});
