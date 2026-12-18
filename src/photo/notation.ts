// Small notation helpers shared by the checker, the Song converter and the editor.
import { parsePitch } from '../core/music';
import type { NoteValue, PageEvent, PageMeasure, PageReading } from './types';
import { NOTE_VALUES } from './types';

const BASE_BEATS: Record<NoteValue, number> = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125 };

/** Duration of one event in quarter-note beats (dots and tuplets applied). */
export function eventBeats(e: Pick<PageEvent, 'duration' | 'dots' | 'tuplet'>): number {
  let b = BASE_BEATS[e.duration] ?? 1;
  if (e.dots === 1) b *= 1.5;
  else if (e.dots === 2) b *= 1.75;
  if (e.tuplet && e.tuplet.actual > 0 && e.tuplet.normal > 0) b *= e.tuplet.normal / e.tuplet.actual;
  return b;
}

export const barBeats = (ts: [number, number]) => (ts[0] * 4) / ts[1];

/** Lenient pitch parsing: accepts "F#4", "f#4", "B♭3", "Cx5" (double sharp). Returns null when unreadable. */
export function parsePitchName(name: string): number | null {
  const s = name.trim().replace(/♯/g, '#').replace(/♭/g, 'b').replace(/𝄪/g, '##').replace(/𝄫/g, 'bb').replace(/♮/g, '');
  const m = /^([A-Ga-g])(x|#{0,2}|b{0,2})(-?\d)$/.exec(s);
  if (!m) return null;
  const acc = m[2] === 'x' ? '##' : m[2];
  try {
    return parsePitch(`${m[1].toUpperCase()}${acc}${m[3]}`);
  } catch {
    return null;
  }
}

/** Splits events of one staff into voices (voice number -> events in order). Events without a voice are voice 1. */
export function splitVoices(events: PageEvent[]): Map<number, PageEvent[]> {
  const out = new Map<number, PageEvent[]>();
  for (const e of events) {
    const v = e.voice ?? 1;
    if (!out.has(v)) out.set(v, []);
    out.get(v)!.push(e);
  }
  return out;
}

/** A lone whole rest in a voice means "rest for the whole bar", whatever the time signature. */
export function isWholeBarRest(voiceEvents: PageEvent[]): boolean {
  return voiceEvents.length === 1 && voiceEvents[0].kind === 'rest' && voiceEvents[0].duration === 'whole' && !voiceEvents[0].dots && !voiceEvents[0].tuplet;
}

/** Total beats of one voice in a bar of the given nominal length. */
export function voiceBeats(voiceEvents: PageEvent[], nominal: number): number {
  if (isWholeBarRest(voiceEvents)) return nominal;
  return voiceEvents.reduce((s, e) => s + eventBeats(e), 0);
}

export class MalformedReadingError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const int = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined);

function parseTimeSig(v: unknown, where: string): [number, number] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length !== 2) throw new MalformedReadingError(`${where}: time signature should be [beats, beatType]`);
  const [n, d] = v.map(int);
  if (!n || !d || n < 1 || ![1, 2, 4, 8, 16, 32].includes(d)) throw new MalformedReadingError(`${where}: unusual time signature ${JSON.stringify(v)}`);
  return [n, d];
}

function parseEvent(v: unknown, where: string): PageEvent {
  if (!isObj(v)) throw new MalformedReadingError(`${where}: event is not an object`);
  const kind = v.kind;
  if (kind !== 'note' && kind !== 'chord' && kind !== 'rest') throw new MalformedReadingError(`${where}: unknown event kind ${JSON.stringify(kind)}`);
  const duration = v.duration as NoteValue;
  if (!NOTE_VALUES.includes(duration)) throw new MalformedReadingError(`${where}: unknown duration ${JSON.stringify(v.duration)}`);
  const dotsN = int(v.dots) ?? 0;
  const e: PageEvent = { kind, duration, dots: (dotsN >= 2 ? 2 : dotsN <= 0 ? 0 : 1) as 0 | 1 | 2 };
  if (kind !== 'rest') {
    if (!Array.isArray(v.pitches) || v.pitches.length === 0) throw new MalformedReadingError(`${where}: ${kind} without pitches`);
    e.pitches = v.pitches.map(String);
  }
  if (isObj(v.tuplet)) {
    const actual = int(v.tuplet.actual), normal = int(v.tuplet.normal);
    if (actual && normal && actual > 0 && normal > 0) e.tuplet = { actual, normal };
  }
  if (v.tieStart === true && kind !== 'rest') e.tieStart = true;
  const voice = int(v.voice);
  if (voice !== undefined && voice >= 1) e.voice = voice;
  if (Array.isArray(v.fingering) && kind !== 'rest') e.fingering = v.fingering.map((f) => int(f) ?? 0);
  return e;
}

/** Validates and normalizes Claude's JSON answer for one page. Throws MalformedReadingError with a readable reason. */
export function parsePageReading(raw: unknown): PageReading {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new MalformedReadingError('the answer is not valid JSON');
    }
  }
  if (!isObj(raw) || !isObj(raw.page) || !Array.isArray(raw.measures)) throw new MalformedReadingError('the answer is missing "page" or "measures"');
  const p = raw.page;
  const timeSignature = parseTimeSig(p.timeSignature, 'page');
  if (!timeSignature) throw new MalformedReadingError('page: missing time signature');
  const fifths = int(p.keySignatureFifths) ?? 0;
  if (fifths < -7 || fifths > 7) throw new MalformedReadingError(`page: key signature ${fifths} is out of range`);
  const page: PageReading['page'] = { keySignatureFifths: fifths, mode: p.mode === 'minor' ? 'minor' : 'major', timeSignature };
  if (typeof p.tempoText === 'string' && p.tempoText.trim()) page.tempoText = p.tempoText.trim();
  if (typeof p.tempoBpm === 'number' && p.tempoBpm > 0) page.tempoBpm = p.tempoBpm;
  if (typeof p.title === 'string' && p.title.trim()) page.title = p.title.trim();
  if (typeof p.composer === 'string' && p.composer.trim()) page.composer = p.composer.trim();

  const measures: PageMeasure[] = raw.measures.map((m, i) => {
    const where = `measure ${i + 1}`;
    if (!isObj(m) || !isObj(m.staves)) throw new MalformedReadingError(`${where}: missing staves`);
    const staves = m.staves;
    const read = (key: 'right' | 'left') => {
      const list = staves[key] ?? [];
      if (!Array.isArray(list)) throw new MalformedReadingError(`${where}: ${key} staff is not a list`);
      return list.map((e, j) => parseEvent(e, `${where}, ${key} hand event ${j + 1}`));
    };
    const out: PageMeasure = { number: int(m.number) ?? i + 1, staves: { right: read('right'), left: read('left') } };
    const ts = parseTimeSig(m.timeSignature, where);
    if (ts) out.timeSignature = ts;
    const k = int(m.keySignatureFifths);
    if (k !== undefined && k >= -7 && k <= 7) out.keySignatureFifths = k;
    if (m.uncertain === true) out.uncertain = true;
    if (typeof m.uncertainReason === 'string' && m.uncertainReason.trim()) out.uncertainReason = m.uncertainReason.trim();
    return out;
  });
  if (measures.length === 0) throw new MalformedReadingError('no measures were found on the page');
  return { page, measures };
}

const MAJOR = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const MINOR = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];

export function keyName(fifths: number, mode: 'major' | 'minor'): string {
  const i = Math.max(-7, Math.min(7, fifths)) + 7;
  return mode === 'minor' ? `${MINOR[i]} minor` : `${MAJOR[i]} major`;
}
