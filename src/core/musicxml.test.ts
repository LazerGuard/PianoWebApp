// @vitest-environment jsdom
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import fixture from '../library/fixtures/little-study.musicxml?raw';
import { songFromText } from './music';
import { keyFifths, keyName, mergeTies, parseMusicXml, songToMusicXml, unzipMxl } from './musicxml';
import type { ScoreNote, Song } from './types';

const simple = (notes: ScoreNote[]) =>
  mergeTies(notes).map((n) => [n.pitch, n.onsetBeats.toFixed(4), n.durationBeats.toFixed(4), n.hand].join(' '));

function roundTrip(song: Song): Song {
  const xml = songToMusicXml(song);
  return parseMusicXml(xml);
}

describe('parseMusicXml: two-staff fixture', () => {
  const song = parseMusicXml(fixture);

  it('reads metadata', () => {
    expect(song.title).toBe('Little Study in G');
    expect(song.composer).toBe('Test Composer');
    expect(song.key).toBe('G major');
    expect(song.tempoBpm).toBe(92);
    expect(song.timeSig).toEqual([4, 4]);
    expect(song.source).toBe('musicxml');
    expect(song.musicXml).toBe(fixture);
  });

  it('uses actual lengths for the pickup and final bars', () => {
    expect(song.measures.map((m) => m.lengthBeats)).toEqual([1, 4, 4, 4, 4, 4, 4, 3]);
    expect(song.measures.map((m) => m.startBeats)).toEqual([0, 1, 5, 9, 13, 17, 21, 25]);
    expect(song.measures.map((m) => m.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('reads notes, hands, chords, ties, fingering, grace notes and divisions changes', () => {
    expect(song.notes).toHaveLength(37);
    expect(song.notes.filter((n) => n.hand === 'L')).toHaveLength(11);
    expect(song.notes.map((n) => n.id)).toEqual(song.notes.map((_, i) => `n${i}`));
    // sorted by onset then pitch
    for (let i = 1; i < song.notes.length; i++) {
      const a = song.notes[i - 1], b = song.notes[i];
      expect(a.onsetBeats < b.onsetBeats || (a.onsetBeats === b.onsetBeats && a.pitch <= b.pitch)).toBe(true);
    }
    const first = song.notes[0];
    expect(first).toMatchObject({ pitch: 74, onsetBeats: 0, durationBeats: 1, hand: 'R', measure: 1, finger: 5 });
    // tie across bar 3 -> 4
    const a4 = song.notes.filter((n) => n.pitch === 69 && n.hand === 'R' && n.onsetBeats >= 7 && n.onsetBeats <= 9);
    expect(a4.map((n) => [n.onsetBeats, n.durationBeats, !!n.tiedFromPrevious])).toEqual([[7, 2, false], [9, 1, true]]);
    // chord in bar 5
    expect(song.notes.filter((n) => n.onsetBeats === 13 && n.hand === 'R').map((n) => n.pitch)).toEqual([67, 71, 74]);
    expect(song.notes.find((n) => n.pitch === 66)).toMatchObject({ onsetBeats: 16, measure: 5 });
    // grace note skipped, timing intact
    expect(song.notes.filter((n) => n.measure === 6 && n.hand === 'R').map((n) => [n.pitch, n.onsetBeats, n.durationBeats]))
      .toEqual([[76, 17, 1.5], [74, 18.5, 0.5], [72, 19, 1], [71, 20, 1]]);
    // divisions change in bar 7
    expect(song.notes.filter((n) => n.measure === 7).map((n) => [n.pitch, n.onsetBeats, n.durationBeats]))
      .toEqual([[50, 21, 4], [69, 21, 1], [71, 22, 1], [72, 23, 1], [69, 24, 1]]);
    // left-hand tie and final chord
    expect(song.notes.find((n) => n.pitch === 50 && n.onsetBeats === 13)).toMatchObject({ tiedFromPrevious: true, hand: 'L' });
    expect(song.notes.filter((n) => n.onsetBeats === 25).map((n) => [n.pitch, n.durationBeats, n.hand])).toEqual([[43, 3, 'L'], [67, 3, 'R'], [71, 3, 'R']]);
  });

  it('accepts meta overrides', () => {
    const s = parseMusicXml(fixture, { id: 'x1', title: 'Renamed', source: 'catalog', level: 2 });
    expect(s).toMatchObject({ id: 'x1', title: 'Renamed', source: 'catalog', level: 2, composer: 'Test Composer' });
  });

  it('round-trips through songToMusicXml', () => {
    const again = roundTrip(song);
    expect(simple(again.notes)).toEqual(simple(song.notes));
    expect(again.measures.map((m) => [m.startBeats, m.lengthBeats])).toEqual(song.measures.map((m) => [m.startBeats, m.lengthBeats]));
    expect(again.key).toBe('G major');
    expect(again.tempoBpm).toBe(92);
    // existing ties are preserved as ties
    expect(again.notes.filter((n) => n.tiedFromPrevious)).toHaveLength(2);
    expect(again.notes.find((n) => n.pitch === 74)?.finger).toBe(5);
  });
});

describe('parseMusicXml: other layouts', () => {
  const twoParts = `<?xml version="1.0"?>
<score-partwise version="3.1">
  <movement-title>Two Parts</movement-title>
  <part-list><score-part id="P1"/><score-part id="P2"/></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>4</divisions><key><fifths>-3</fifths><mode>minor</mode></key><time><beats>3</beats><beat-type>4</beat-type></time></attributes>
      <direction><direction-type><metronome><beat-unit>quarter</beat-unit><beat-unit-dot/><per-minute>60</per-minute></metronome></direction-type></direction>
      <note><pitch><step>E</step><alter>-1</alter><octave>5</octave></pitch><duration>8</duration><voice>1</voice></note>
      <forward><duration>4</duration></forward>
      <backup><duration>12</duration></backup>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>12</duration><voice>2</voice></note>
    </measure>
    <measure number="2">
      <attributes><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><voice>1</voice></note>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>2</duration><voice>1</voice></note>
      <note><rest/><duration>4</duration><voice>1</voice></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>1</divisions><clef><sign>F</sign><line>4</line></clef></attributes>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>3</duration></note>
    </measure>
    <measure number="2">
      <note><rest/><duration>1</duration></note>
      <note><pitch><step>G</step><octave>2</octave></pitch><duration>1</duration></note>
    </measure>
  </part>
</score-partwise>`;

  it('treats two single-staff parts as right and left hand, with forward/backup/voices and time changes', () => {
    const s = parseMusicXml(twoParts);
    expect(s.title).toBe('Two Parts');
    expect(s.key).toBe('C minor');
    expect(s.tempoBpm).toBe(90); // dotted quarter = 60
    expect(s.measures.map((m) => [m.startBeats, m.lengthBeats, m.timeSig.join('/')])).toEqual([[0, 3, '3/4'], [3, 2, '2/4']]);
    expect(s.notes.map((n) => [n.pitch, n.onsetBeats, n.durationBeats, n.hand, n.measure])).toEqual([
      [48, 0, 3, 'L', 1],
      [67, 0, 3, 'R', 1],
      [75, 0, 2, 'R', 1],
      [72, 3, 0.5, 'R', 2],
      [74, 3.5, 0.5, 'R', 2],
      [43, 4, 1, 'L', 2],
    ]);
  });

  it('defaults tempo to 100 and rejects non-MusicXML', () => {
    const s = parseMusicXml('<score-partwise><part-list/><part id="P1"><measure><attributes><divisions>1</divisions></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>');
    expect(s.tempoBpm).toBe(100);
    expect(s.title).toBe('Untitled');
    expect(s.notes).toHaveLength(1);
    expect(() => parseMusicXml('<html></html>')).toThrow(/not a MusicXML/);
    expect(() => parseMusicXml('<<<')).toThrow(/valid XML/);
  });
});

describe('songToMusicXml', () => {
  it('round-trips chords, rests, 16ths, triplets, dotted notes and both hands', () => {
    const song = songFromText({
      bpm: 120,
      right: 'C4+E4+G4:1 r:0.5 D4:0.25 E4:0.25 F4:0.333333 G4:0.333333 A4:0.333334 B4:1.5 C5:0.5 | Bb4:3 r:1',
      left: 'C3:2 G2:2 | F2+C3:4',
    });
    song.key = 'F major';
    const xml = songToMusicXml(song);
    expect(xml).toContain('<time-modification>');
    expect(xml).toContain('<step>B</step><alter>-1</alter>'); // flats in F major
    const back = parseMusicXml(xml);
    expect(simple(back.notes)).toEqual(simple(song.notes));
    expect(back.tempoBpm).toBe(120);
    expect(back.key).toBe('F major');
  });

  it('splits notes across barlines with ties and unrepresentable durations into tied values', () => {
    const song = songFromText({ right: 'C5:1 D5:5 E5:1.25 F5:0.75', left: 'C3:8' });
    const back = parseMusicXml(songToMusicXml(song));
    expect(simple(back.notes)).toEqual(simple(song.notes));
    // D5 (5 beats from beat 1) -> 3 beats in bar 1 + 2 beats in bar 2
    const d5 = back.notes.filter((n) => n.pitch === 74);
    expect(d5.map((n) => [n.onsetBeats, n.durationBeats, !!n.tiedFromPrevious])).toEqual([[1, 3, false], [4, 2, true]]);
    expect(back.notes.filter((n) => n.pitch === 76).length).toBe(2); // 1.25 = quarter + tied 16th
  });

  it('writes overlapping notes of different lengths as separate voices', () => {
    const song = songFromText({ right: 'C5:1 D5:1 E5:1 F5:1' });
    song.notes.push({ id: 'x', pitch: 64, onsetBeats: 0, durationBeats: 4, hand: 'R', measure: 1 });
    const xml = songToMusicXml(song);
    expect(xml).toContain('<voice>2</voice>');
    expect(simple(parseMusicXml(xml).notes)).toEqual(simple(song.notes));
  });

  it('handles pickups, time signature changes and empty staves', () => {
    const song = songFromText({ right: 'G4:1 C5:3 E5:2' });
    song.measures = [
      { index: 1, startBeats: 0, lengthBeats: 1, timeSig: [3, 4] },
      { index: 2, startBeats: 1, lengthBeats: 3, timeSig: [3, 4] },
      { index: 3, startBeats: 4, lengthBeats: 3, timeSig: [6, 8] },
    ];
    song.timeSig = [3, 4];
    const xml = songToMusicXml(song);
    expect(xml).toContain('implicit="yes"');
    expect(xml).toContain('<rest measure="yes"/>');
    const back = parseMusicXml(xml);
    expect(back.measures.map((m) => [m.startBeats, m.lengthBeats, m.timeSig.join('/')])).toEqual([[0, 1, '3/4'], [1, 3, '3/4'], [4, 3, '6/8']]);
    expect(simple(back.notes)).toEqual(simple(song.notes));
  });

  it('escapes titles and produces well-formed XML', () => {
    const song = songFromText({ title: 'Rock & <Roll>', right: 'C4:4' });
    song.composer = 'A "B"';
    const back = parseMusicXml(songToMusicXml(song));
    expect(back.title).toBe('Rock & <Roll>');
    expect(back.composer).toBe('A "B"');
  });
});

describe('keys', () => {
  it('converts between fifths and names', () => {
    expect(keyName(1)).toBe('G major');
    expect(keyName(-3, 'minor')).toBe('C minor');
    expect(keyFifths('Bb major')).toEqual({ fifths: -2, mode: 'major' });
    expect(keyFifths('F# minor')).toEqual({ fifths: 3, mode: 'minor' });
    expect(keyFifths(undefined)).toEqual({ fifths: 0, mode: 'major' });
  });
});

describe('unzipMxl', () => {
  it('uses the container rootfile', async () => {
    const zip = new JSZip();
    zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="score/main.musicxml"/></rootfiles></container>');
    zip.file('other.xml', '<nope/>');
    zip.file('score/main.musicxml', fixture);
    const data = await zip.generateAsync({ type: 'arraybuffer' });
    expect(await unzipMxl(data)).toBe(fixture);
  });
  it('falls back to the first xml file', async () => {
    const zip = new JSZip();
    zip.file('META-INF/container.xml', '<container/>');
    zip.file('song.xml', '<score-partwise/>');
    expect(await unzipMxl(await zip.generateAsync({ type: 'arraybuffer' }))).toBe('<score-partwise/>');
  });
  it('rejects non-zip data', async () => {
    await expect(unzipMxl(new TextEncoder().encode('hello').buffer as ArrayBuffer)).rejects.toThrow(/not a valid/);
  });
});
