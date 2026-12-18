// MusicXML <-> Song conversion.
//
// parseMusicXml: score-partwise only. Repeats / voltas / D.C. / D.S. are NOT unfolded: the song is
// read straight through, once. Grace notes are skipped. Only the first tempo mark is used.
//
// songToMusicXml: one piano part with two staves (staff 1 = right hand, staff 2 = left hand).
import JSZip from 'jszip';
import type { Hand, Measure, ScoreNote, Song } from './types';

// ---------------------------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------------------------

const MAJOR_BY_FIFTHS: Record<number, string> = {
  [-7]: 'Cb', [-6]: 'Gb', [-5]: 'Db', [-4]: 'Ab', [-3]: 'Eb', [-2]: 'Bb', [-1]: 'F',
  0: 'C', 1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B', 6: 'F#', 7: 'C#',
};
const MINOR_BY_FIFTHS: Record<number, string> = {
  [-7]: 'Ab', [-6]: 'Eb', [-5]: 'Bb', [-4]: 'F', [-3]: 'C', [-2]: 'G', [-1]: 'D',
  0: 'A', 1: 'E', 2: 'B', 3: 'F#', 4: 'C#', 5: 'G#', 6: 'D#', 7: 'A#',
};

/** fifths + mode -> "G major" / "E minor". */
export function keyName(fifths: number, mode: string = 'major'): string {
  const minor = mode.toLowerCase() === 'minor';
  const f = Math.max(-7, Math.min(7, Math.round(fifths)));
  return `${(minor ? MINOR_BY_FIFTHS : MAJOR_BY_FIFTHS)[f]} ${minor ? 'minor' : 'major'}`;
}

/** "G major" -> {fifths: 1, mode: 'major'}; "Bb minor" -> {-5, minor}. Unknown -> C major. */
export function keyFifths(key: string | undefined): { fifths: number; mode: 'major' | 'minor' } {
  const m = /^\s*([A-Ga-g])\s*(#|b|♯|♭|sharp|flat)?(?:[\s-]*(major|minor|maj|min|m))?\s*$/i.exec(key ?? '');
  if (!m) return { fifths: 0, mode: 'major' };
  const acc = m[2] ? (m[2] === '#' || m[2] === '♯' || /sharp/i.test(m[2]) ? '#' : 'b') : '';
  const tonic = m[1].toUpperCase() + acc;
  const modeTok = (m[3] ?? 'major').toLowerCase();
  const mode = modeTok === 'minor' || modeTok === 'min' || m[3] === 'm' ? 'minor' : 'major';
  const table = mode === 'minor' ? MINOR_BY_FIFTHS : MAJOR_BY_FIFTHS;
  for (const [f, name] of Object.entries(table)) if (name === tonic) return { fifths: Number(f), mode };
  return { fifths: 0, mode: 'major' };
}

// ---------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------

const STEP_SEMITONES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

const child = (el: Element, name: string): Element | null => {
  for (const c of Array.from(el.children)) if (c.localName === name) return c;
  return null;
};
const children = (el: Element, name: string): Element[] => Array.from(el.children).filter((c) => c.localName === name);
const text = (el: Element | null | undefined, name?: string): string | undefined => {
  if (!el) return undefined;
  const t = name ? child(el, name) : el;
  const s = t?.textContent?.trim();
  return s ? s : undefined;
};
const num = (el: Element | null | undefined, name?: string): number | undefined => {
  const s = text(el, name);
  if (s === undefined) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
};

const BEAT_UNIT_BEATS: Record<string, number> = {
  whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125, breve: 8,
};

type RawNote = {
  measureIdx: number; // 0-based
  onsetInMeasure: number; // beats
  durationBeats: number;
  pitch: number;
  hand: Hand;
  finger?: number;
  tiedFromPrevious?: boolean;
};

type MeasureInfo = { content: number; timeSig?: [number, number]; implicit: boolean };

function parseTimeSig(timeEl: Element): [number, number] | undefined {
  // <beats> may be "3+2"; take the first beats/beat-type pair.
  const beats = text(timeEl, 'beats');
  const type = num(timeEl, 'beat-type');
  if (!beats || !type) return undefined;
  const n = beats.split('+').reduce((a, b) => a + Number(b), 0);
  return Number.isFinite(n) && n > 0 ? [n, type] : undefined;
}

/** Parse MusicXML text (uncompressed) into a Song. Staff 1 = right hand, staff 2 = left hand. */
export function parseMusicXml(xml: string, meta?: Partial<Song>): Song {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('This file is not valid XML.');
  const root = doc.documentElement;
  if (root.localName === 'score-timewise') throw new Error('score-timewise MusicXML is not supported; please export as score-partwise.');
  if (root.localName !== 'score-partwise') throw new Error('This is not a MusicXML score (no <score-partwise> element).');

  const parts = children(root, 'part');
  if (!parts.length) throw new Error('The MusicXML score has no parts.');

  // Title / composer
  const work = child(root, 'work');
  const title = text(work, 'work-title') ?? text(root, 'movement-title');
  const ident = child(root, 'identification');
  const composer = ident ? children(ident, 'creator').find((c) => c.getAttribute('type') === 'composer')?.textContent?.trim() : undefined;

  let tempo: number | undefined;
  let key: string | undefined;
  const measureInfos: MeasureInfo[] = [];
  const raw: RawNote[] = [];

  // Which parts carry notes? Single-staff parts: first is R, later ones L.
  const notedParts = parts.filter((p) => Array.from(p.getElementsByTagName('note')).some((n) => child(n, 'pitch')));
  const usedParts = notedParts.length ? notedParts : [parts[0]];

  usedParts.forEach((part, partIdx) => {
    let divisions = 1;
    let staves = 1;
    let timeSig: [number, number] | undefined;
    children(part, 'measure').forEach((mEl, mIdx) => {
      const info = (measureInfos[mIdx] ??= { content: 0, implicit: false });
      if (mEl.getAttribute('implicit') === 'yes') info.implicit = true;
      let pos = 0; // beats from measure start
      let maxPos = 0;
      let lastOnset = 0;
      const handOf = (noteEl: Element): Hand => {
        if (staves >= 2) return (num(noteEl, 'staff') ?? 1) >= 2 ? 'L' : 'R';
        return partIdx === 0 ? 'R' : 'L';
      };
      for (const el of Array.from(mEl.children)) {
        switch (el.localName) {
          case 'attributes': {
            const d = num(el, 'divisions');
            if (d && d > 0) divisions = d;
            const st = num(el, 'staves');
            if (st) staves = st;
            const t = child(el, 'time');
            if (t) {
              const ts = parseTimeSig(t);
              if (ts) timeSig = ts;
            }
            const k = child(el, 'key');
            if (k && key === undefined) {
              const f = num(k, 'fifths');
              if (f !== undefined) key = keyName(f, text(k, 'mode') ?? 'major');
            }
            break;
          }
          case 'backup':
            pos -= (num(el, 'duration') ?? 0) / divisions;
            if (pos < 0) pos = 0;
            break;
          case 'forward':
            pos += (num(el, 'duration') ?? 0) / divisions;
            maxPos = Math.max(maxPos, pos);
            break;
          case 'direction':
          case 'sound': {
            if (tempo !== undefined) break;
            const snd = el.localName === 'sound' ? el : child(el, 'sound');
            const st = snd?.getAttribute('tempo');
            if (st && Number(st) > 0) { tempo = Number(st); break; }
            const met = el.getElementsByTagName('metronome')[0];
            if (met) {
              const unit = text(met, 'beat-unit');
              const pm = num(met, 'per-minute');
              if (unit && pm) {
                const dots = children(met, 'beat-unit-dot').length;
                const beats = (BEAT_UNIT_BEATS[unit] ?? 1) * (dots ? 2 - 1 / 2 ** dots : 1);
                tempo = pm * beats;
              }
            }
            break;
          }
          case 'note': {
            if (child(el, 'grace')) break; // grace notes take no time
            const dur = (num(el, 'duration') ?? 0) / divisions;
            const isChord = !!child(el, 'chord');
            const onset = isChord ? lastOnset : pos;
            if (!isChord) {
              lastOnset = pos;
              pos += dur;
              maxPos = Math.max(maxPos, pos);
            }
            const p = child(el, 'pitch');
            if (!p || child(el, 'rest') || child(el, 'cue')) break;
            const step = text(p, 'step')?.toUpperCase();
            const octave = num(p, 'octave');
            if (!step || !(step in STEP_SEMITONES) || octave === undefined) break;
            const pitch = (octave + 1) * 12 + STEP_SEMITONES[step] + Math.round(num(p, 'alter') ?? 0);
            const tieStop =
              children(el, 'tie').some((t) => t.getAttribute('type') === 'stop') ||
              Array.from(el.getElementsByTagName('tied')).some((t) => t.getAttribute('type') === 'stop');
            const fingerEl = Array.from(el.getElementsByTagName('fingering'))[0];
            const finger = fingerEl ? Number(fingerEl.textContent?.trim()) : NaN;
            raw.push({
              measureIdx: mIdx,
              onsetInMeasure: onset,
              durationBeats: dur,
              pitch,
              hand: handOf(el),
              ...(Number.isInteger(finger) && finger >= 1 && finger <= 5 ? { finger } : {}),
              ...(tieStop ? { tiedFromPrevious: true } : {}),
            });
            break;
          }
        }
      }
      info.content = Math.max(info.content, maxPos);
      if (partIdx === 0 && timeSig) info.timeSig = timeSig;
    });
  });

  // Measures: actual lengths for pickup / implicit / final bars; otherwise at least the nominal length.
  const measures: Measure[] = [];
  let start = 0;
  let curSig: [number, number] = measureInfos.find((m) => m.timeSig)?.timeSig ?? [4, 4];
  measureInfos.forEach((info, i) => {
    if (info.timeSig) curSig = info.timeSig;
    const nominal = (curSig[0] * 4) / curSig[1];
    const content = round6(info.content);
    const useActual = content > 0 && (info.implicit || i === 0 || i === measureInfos.length - 1);
    const length = useActual ? content : Math.max(content, nominal);
    measures.push({ index: i + 1, startBeats: round6(start), lengthBeats: round6(length), timeSig: curSig });
    start += length;
  });
  if (!measures.length) measures.push({ index: 1, startBeats: 0, lengthBeats: 4, timeSig: [4, 4] });

  const notes = raw
    .map((r) => ({
      pitch: r.pitch,
      onsetBeats: round6(measures[r.measureIdx].startBeats + r.onsetInMeasure),
      durationBeats: round6(r.durationBeats),
      hand: r.hand,
      measure: r.measureIdx + 1,
      ...(r.finger !== undefined ? { finger: r.finger } : {}),
      ...(r.tiedFromPrevious ? { tiedFromPrevious: true } : {}),
    }))
    .sort((a, b) => a.onsetBeats - b.onsetBeats || a.pitch - b.pitch)
    .map((n, i): ScoreNote => ({ id: `n${i}`, ...n }));

  const song: Song = {
    id: 'mxl-' + (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)),
    title: title ?? 'Untitled',
    ...(composer ? { composer } : {}),
    source: 'musicxml',
    ...(key ? { key } : {}),
    musicXml: xml,
    tempoBpm: Math.round((tempo ?? 100) * 100) / 100,
    timeSig: measures[0].timeSig,
    measures,
    notes,
    createdAt: new Date().toISOString(),
  };
  return { ...song, ...stripUndefined(meta ?? {}) };
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Merge tie chains (continuations) into single notes. Handy for comparisons and analysis. */
export function mergeTies(notes: ScoreNote[]): ScoreNote[] {
  const out: ScoreNote[] = [];
  const open = new Map<string, ScoreNote>(); // hand+pitch -> note ending last
  for (const n of [...notes].sort((a, b) => a.onsetBeats - b.onsetBeats || a.pitch - b.pitch)) {
    const k = n.hand + n.pitch;
    const prev = open.get(k);
    if (n.tiedFromPrevious && prev && Math.abs(prev.onsetBeats + prev.durationBeats - n.onsetBeats) < 1e-4) {
      prev.durationBeats = round6(prev.durationBeats + n.durationBeats);
      continue;
    }
    const copy: ScoreNote = { ...n };
    delete copy.tiedFromPrevious;
    out.push(copy);
    open.set(k, copy);
  }
  return out;
}

/** Extract the main score from a compressed .mxl file. */
export async function unzipMxl(data: ArrayBuffer): Promise<string> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new Error('This .mxl file is not a valid compressed MusicXML (zip) archive.');
  }
  const container = zip.file('META-INF/container.xml');
  if (container) {
    const c = await container.async('string');
    const m = /<rootfile[^>]*full-path\s*=\s*"([^"]+)"/.exec(c);
    const f = m && zip.file(m[1]);
    if (f) return f.async('string');
  }
  const candidate = Object.values(zip.files).find(
    (f) => !f.dir && !f.name.startsWith('META-INF/') && /\.(xml|musicxml)$/i.test(f.name),
  );
  if (!candidate) throw new Error('No MusicXML score found inside the .mxl archive.');
  return candidate.async('string');
}

// ---------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------

/** Divisions per quarter note: 24 supports 32nds (3), 16ths (6), triplet 16ths (4), triplet 8ths (8). */
const DIV = 24;
const u = (beats: number) => Math.round(beats * DIV);

type NoteValue = { dur: number; type: string; dots: number; triplet: boolean };
const PLAIN_VALUES: NoteValue[] = [];
for (const [base, type] of [[96, 'whole'], [48, 'half'], [24, 'quarter'], [12, 'eighth'], [6, '16th'], [3, '32nd']] as const) {
  PLAIN_VALUES.push({ dur: base, type, dots: 0, triplet: false });
  if (base >= 6) PLAIN_VALUES.push({ dur: base * 1.5, type, dots: 1, triplet: false });
  if (base >= 12) PLAIN_VALUES.push({ dur: base * 1.75, type, dots: 2, triplet: false });
}
const TRIPLET_VALUES: NoteValue[] = [
  { dur: 64, type: 'whole', dots: 0, triplet: true },
  { dur: 32, type: 'half', dots: 0, triplet: true },
  { dur: 16, type: 'quarter', dots: 0, triplet: true },
  { dur: 8, type: 'eighth', dots: 0, triplet: true },
  { dur: 4, type: '16th', dots: 0, triplet: true },
];
const byDurDesc = (a: NoteValue, b: NoteValue) => b.dur - a.dur || Number(a.triplet) - Number(b.triplet);
PLAIN_VALUES.sort(byDurDesc);
const ALL_VALUES = [...PLAIN_VALUES, ...TRIPLET_VALUES].sort(byDurDesc);

/** Split a duration (divisions) into notatable values, largest first. */
function decompose(d: number): NoteValue[] {
  const out: NoteValue[] = [];
  let rem = d;
  // A multiple of 3 is always expressible without triplets.
  const pick = (r: number) => (r % 3 === 0 ? PLAIN_VALUES : ALL_VALUES).find((v) => v.dur <= r);
  while (rem > 0) {
    const v = pick(rem);
    if (!v) {
      // Off-grid remainder (1-2 divisions): write it as a 64th-ish note of the exact duration.
      out.push({ dur: rem, type: '64th', dots: 0, triplet: false });
      break;
    }
    out.push(v);
    rem -= v.dur;
  }
  return out;
}

const SHARP_SPELL: [string, number][] = [['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0]];
const FLAT_SPELL: [string, number][] = [['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]];

function spell(pitch: number, fifths: number): { step: string; alter: number; octave: number } {
  const [step, alter] = (fifths < 0 ? FLAT_SPELL : SHARP_SPELL)[((pitch % 12) + 12) % 12];
  return { step, alter, octave: Math.floor(pitch / 12) - 1 };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

type WNote = { pitch: number; finger?: number; tieFromPrev: boolean; tieToNext: boolean };
type WGroup = { on: number; end: number; notes: WNote[] }; // a chord in one voice
type WMeasure = { start: number; len: number; timeSig: [number, number] };

/** Generate a two-staff piano MusicXML document from a Song (used by MIDI and photo import). */
export function songToMusicXml(song: Song): string {
  const { fifths, mode } = keyFifths(song.key);

  // Measures (in divisions), contiguous, extended to cover every note.
  const ms: WMeasure[] = [];
  let cursor = u(song.measures[0]?.startBeats ?? 0);
  for (const m of song.measures) {
    const len = u(m.lengthBeats);
    if (len <= 0) continue;
    ms.push({ start: cursor, len, timeSig: m.timeSig });
    cursor += len;
  }
  const lastEnd = Math.max(0, ...song.notes.map((n) => u(n.onsetBeats + n.durationBeats)));
  const tailSig = ms[ms.length - 1]?.timeSig ?? song.timeSig ?? [4, 4];
  while (cursor < lastEnd || !ms.length) {
    const len = u((tailSig[0] * 4) / tailSig[1]);
    ms.push({ start: cursor, len, timeSig: tailSig });
    cursor += len;
  }

  // Ties already present in the song: link each continuation to the note ending where it starts.
  const tieToNext = new Set<ScoreNote>();
  for (const n of song.notes) {
    if (!n.tiedFromPrevious) continue;
    const prev = song.notes.find((p) => p !== n && p.hand === n.hand && p.pitch === n.pitch && u(p.onsetBeats + p.durationBeats) === u(n.onsetBeats));
    if (prev) tieToNext.add(prev);
  }

  // Per hand: chord groups -> voices (greedy: first voice that is free at the onset).
  const voicesByHand = (hand: Hand): WGroup[][] => {
    const groups = new Map<string, WGroup>();
    for (const n of song.notes) {
      if (n.hand !== hand) continue;
      const on = u(n.onsetBeats);
      const end = Math.max(on + 1, u(n.onsetBeats + n.durationBeats));
      const k = `${on}:${end}`;
      const g = groups.get(k) ?? { on, end, notes: [] };
      groups.set(k, g);
      if (g.notes.some((x) => x.pitch === n.pitch)) continue;
      g.notes.push({ pitch: n.pitch, finger: n.finger, tieFromPrev: !!n.tiedFromPrevious, tieToNext: tieToNext.has(n) });
    }
    const sorted = [...groups.values()].sort((a, b) => a.on - b.on || b.end - a.end);
    const voices: WGroup[][] = [];
    for (const g of sorted) {
      g.notes.sort((a, b) => a.pitch - b.pitch);
      const v = voices.find((vs) => vs[vs.length - 1].end <= g.on);
      if (v) v.push(g);
      else voices.push([g]);
    }
    return voices;
  };
  const staffVoices: [WGroup[][], WGroup[][]] = [voicesByHand('R'), voicesByHand('L')];

  const out: string[] = [];
  const w = (s: string) => out.push(s);
  w('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
  w('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  w('<score-partwise version="4.0">');
  w(`  <work><work-title>${esc(song.title ?? 'Untitled')}</work-title></work>`);
  w('  <identification>');
  if (song.composer) w(`    <creator type="composer">${esc(song.composer)}</creator>`);
  w('    <encoding><software>Piano practice app</software></encoding>');
  w('  </identification>');
  w('  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>');
  w('  <part id="P1">');

  const beamUnit = (ts: [number, number]) => (ts[1] === 8 && ts[0] % 3 === 0 && ts[0] > 3 ? 36 : ts[1] === 8 ? 12 : DIV);

  const hasPickup = ms.length > 1 && ms[0].len < u((ms[0].timeSig[0] * 4) / ms[0].timeSig[1]);
  ms.forEach((m, mi) => {
    const nominal = u((m.timeSig[0] * 4) / m.timeSig[1]);
    const implicit = m.len < nominal && (mi === 0 || mi < ms.length - 1);
    const number = hasPickup ? mi : mi + 1;
    w(`    <measure number="${number}"${implicit ? ' implicit="yes"' : ''}>`);
    const prevSig = mi > 0 ? ms[mi - 1].timeSig : undefined;
    const sigChanged = !prevSig || prevSig[0] !== m.timeSig[0] || prevSig[1] !== m.timeSig[1];
    if (mi === 0) {
      w('      <attributes>');
      w(`        <divisions>${DIV}</divisions>`);
      w(`        <key><fifths>${fifths}</fifths><mode>${mode}</mode></key>`);
      w(`        <time><beats>${m.timeSig[0]}</beats><beat-type>${m.timeSig[1]}</beat-type></time>`);
      w('        <staves>2</staves>');
      w('        <clef number="1"><sign>G</sign><line>2</line></clef>');
      w('        <clef number="2"><sign>F</sign><line>4</line></clef>');
      w('      </attributes>');
      const bpm = Math.round(song.tempoBpm || 100);
      w('      <direction placement="above">');
      w(`        <direction-type><metronome parentheses="no"><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type>`);
      w('        <staff>1</staff>');
      w(`        <sound tempo="${bpm}"/>`);
      w('      </direction>');
    } else if (sigChanged) {
      w(`      <attributes><time><beats>${m.timeSig[0]}</beats><beat-type>${m.timeSig[1]}</beat-type></time></attributes>`);
    }

    const mEnd = m.start + m.len;
    const unit = beamUnit(m.timeSig);
    let wroteAny = false;
    for (let staff = 1; staff <= 2; staff++) {
      const voices = staffVoices[staff - 1];
      const vCount = Math.max(1, voices.length);
      for (let vi = 0; vi < vCount; vi++) {
        const voiceNo = (staff - 1) * 4 + vi + 1;
        const groups = (voices[vi] ?? []).filter((g) => g.on < mEnd && g.end > m.start);
        if (vi > 0 && !groups.length) continue;
        if (wroteAny) w(`      <backup><duration>${m.len}</duration></backup>`);
        wroteAny = true;
        if (vi === 0 && !groups.length) {
          w(`      <note><rest measure="yes"/><duration>${m.len}</duration><voice>${voiceNo}</voice><staff>${staff}</staff></note>`);
          continue;
        }
        // Build the event list for this voice in this measure.
        type Ev = { pos: number; v: NoteValue; notes?: { n: WNote; tieStop: boolean; tieStart: boolean }[] };
        const evs: Ev[] = [];
        let pos = m.start;
        const gap = (to: number) => {
          if (to <= pos) return;
          if (vi === 0) for (const v of decompose(to - pos)) { evs.push({ pos, v }); pos += v.dur; }
          else { evs.push({ pos, v: { dur: to - pos, type: 'forward', dots: 0, triplet: false } }); pos = to; }
        };
        for (const g of groups) {
          const s = Math.max(g.on, m.start, pos);
          const e = Math.min(g.end, mEnd);
          if (e <= s) continue;
          gap(s);
          const pieces = decompose(e - s);
          pieces.forEach((v, pi) => {
            const first = pi === 0;
            const last = pi === pieces.length - 1;
            evs.push({
              pos,
              v,
              notes: g.notes.map((n) => ({
                n,
                tieStop: !first || s > g.on || n.tieFromPrev,
                tieStart: !last || g.end > mEnd || n.tieToNext,
              })),
            });
            pos += v.dur;
          });
        }
        gap(mEnd);

        // Beams: runs of eighth-or-shorter notes inside one beat group.
        const beamable = (ev: Ev) => !!ev.notes && ['eighth', '16th', '32nd', '64th'].includes(ev.v.type);
        const beams: (string | undefined)[] = evs.map(() => undefined);
        for (let i = 0; i < evs.length; ) {
          if (!beamable(evs[i])) { i++; continue; }
          const grp = Math.floor((evs[i].pos - m.start) / unit);
          let j = i;
          while (j + 1 < evs.length && beamable(evs[j + 1]) && Math.floor((evs[j + 1].pos - m.start) / unit) === grp) j++;
          if (j > i) for (let k = i; k <= j; k++) beams[k] = k === i ? 'begin' : k === j ? 'end' : 'continue';
          i = j + 1;
        }
        // Tuplet brackets: runs of triplet values, closed after each complete group.
        const tuplets: (string | undefined)[] = evs.map(() => undefined);
        for (let i = 0; i < evs.length; ) {
          if (!evs[i].v.triplet) { i++; continue; }
          const groupDur = evs[i].v.dur * 3;
          let acc = 0;
          let j = i;
          for (; j < evs.length && evs[j].v.triplet; j++) {
            acc += evs[j].v.dur;
            if (acc >= groupDur) break;
          }
          if (j >= evs.length || !evs[j].v.triplet) j--;
          tuplets[i] = 'start';
          tuplets[j] = j === i ? 'startstop' : 'stop';
          i = j + 1;
        }

        evs.forEach((ev, ei) => {
          if (ev.v.type === 'forward') {
            w(`      <forward><duration>${ev.v.dur}</duration></forward>`);
            return;
          }
          const common = (chord: boolean, body: string, ties: string, notations: string) => {
            let s = '      <note>';
            if (chord) s += '<chord/>';
            s += body + `<duration>${ev.v.dur}</duration>` + ties + `<voice>${voiceNo}</voice><type>${ev.v.type}</type>`;
            s += '<dot/>'.repeat(ev.v.dots);
            if (ev.v.triplet) s += '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
            s += `<staff>${staff}</staff>`;
            if (!chord && beams[ei]) s += `<beam number="1">${beams[ei]}</beam>`;
            const t = tuplets[ei];
            let tupletXml = '';
            if (!chord && t) tupletXml = t === 'startstop' ? '<tuplet type="start" bracket="no"/><tuplet type="stop"/>' : `<tuplet type="${t}" bracket="no"/>`;
            if (notations || tupletXml) s += `<notations>${notations}${tupletXml}</notations>`;
            return s + '</note>';
          };
          if (!ev.notes) {
            w(common(false, '<rest/>', '', ''));
            return;
          }
          ev.notes.forEach(({ n, tieStop, tieStart }, ni) => {
            const p = spell(n.pitch, fifths);
            const pitchXml = `<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch>`;
            const ties = (tieStop ? '<tie type="stop"/>' : '') + (tieStart ? '<tie type="start"/>' : '');
            let notations = (tieStop ? '<tied type="stop"/>' : '') + (tieStart ? '<tied type="start"/>' : '');
            if (n.finger && !tieStop) notations += `<technical><fingering>${n.finger}</fingering></technical>`;
            w(common(ni > 0, pitchXml, ties, notations));
          });
        });
      }
    }
    if (mi === ms.length - 1) w('      <barline location="right"><bar-style>light-heavy</bar-style></barline>');
    w('    </measure>');
  });
  w('  </part>');
  w('</score-partwise>');
  return out.join('\n') + '\n';
}
