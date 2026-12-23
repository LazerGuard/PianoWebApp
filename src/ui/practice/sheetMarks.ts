// Marks drawn on the notation: crosses, "early"/"late", and the wrong keys that were played.
import type { GraphicalNote, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import type { Hand, MatchResultKind, ScoreNote, Song } from '../../core/types';
import { keyFifths } from '../../core/musicxml';
import { STATUS_COLOURS } from './rollLayout';

/** A wrong key: which, where in the music, and when it was let go (performance.now(); not set while it is down). */
export type PlayedMark = { id: number; pitch: number; beat: number; /** Draw it on the staff of this hand; otherwise on the nearest. */ hand?: Hand; offMs?: number };

/** After a wrong key is let go, its red note fades out in this time. */
export const FADE_MS = 1000;

const NO_ACCIDENTAL = 2; // AccidentalEnum.NONE; the library itself is only loaded when needed
const NS = 'http://www.w3.org/2000/svg';
const SPACE = 10; // between two staff lines, in the units of the drawing
const LETTERS = [0, 2, 4, 5, 7, 9, 11];
const NAMES = 'CDEFGAB';
/** A key this many steps above or below the staff is drawn at the edge; its name tells the rest. */
const MAX_OFF_STAFF = 9;

function headOf(g: GraphicalNote): SVGGraphicsElement | undefined {
  const v = g as VexFlowGraphicalNote;
  const heads = v.getNoteheadSVGs?.() ?? [];
  return (heads[v.vfnoteIndex ?? 0] ?? heads[0]) as unknown as SVGGraphicsElement | undefined;
}
const el = (name: string, attrs: Record<string, string | number>, text?: string) => {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text) e.textContent = text;
  return e;
};
const measureOf = (g: GraphicalNote) => g.parentVoiceEntry.parentStaffEntry.parentMeasure;
/** The top line of the staff the note is on. */
const staffTop = (g: GraphicalNote) => measureOf(g).PositionAndShape.AbsolutePosition.y * SPACE;

/** Marks a judged note so that it does not rely on colour alone: a cross, or "early" / "late" under the staff. */
export function markNote(g: GraphicalNote, kind: MatchResultKind | undefined) {
  try {
    const head = headOf(g);
    const parent = head?.parentElement;
    if (!head || !parent) return;
    const id = `x${(g as VexFlowGraphicalNote).vfnoteIndex ?? 0}`;
    parent.querySelector(`:scope > [data-mark="${id}"]`)?.remove();
    const b = head.getBBox();
    let mark: SVGElement | undefined;
    if (kind === 'wrong' || kind === 'missed') {
      const m = 3;
      const [x1, y1, x2, y2] = [b.x - m, b.y - m, b.x + b.width + m, b.y + b.height + m];
      mark = el('path', { d: `M${x1} ${y1}L${x2} ${y2}M${x1} ${y2}L${x2} ${y1}`, style: `stroke:${STATUS_COLOURS.wrong};stroke-width:2;fill:none` });
    } else if (kind === 'early' || kind === 'late') {
      const x = b.x + b.width / 2;
      const y = Math.max(b.y + b.height, staffTop(g) + 4 * SPACE) + 14;
      // one word is enough for the notes of a chord, and for neighbours too close together for two
      const taken = [...(head.ownerSVGElement?.querySelectorAll('[data-timing]') ?? [])].some((t) => Math.abs(Number(t.getAttribute('x')) - x) < 26 && Math.abs(Number(t.getAttribute('y')) - y) < 11 && t.textContent === kind);
      if (!taken) mark = el('text', { x, y, 'data-timing': '', 'text-anchor': 'middle', style: `fill:${STATUS_COLOURS[kind]};stroke:#fff;stroke-width:3;paint-order:stroke;font:600 11px system-ui,sans-serif` }, kind);
    }
    if (!mark) return;
    mark.setAttribute('data-mark', id);
    parent.appendChild(mark);
  } catch {
    // note not drawn: ignore
  }
}

/** Steps of the scale from the lowest C, for a pitch without accidental. */
const stepOf = (natural: number) => Math.floor(natural / 12) * 7 + LETTERS.indexOf(((natural % 12) + 12) % 12);

/** How to write a key: its step of the scale and its name. Black keys: flat in flat keys, or when next to the note that was meant. */
export function spell(pitch: number, flats: boolean, near?: number): { step: number; name: string } {
  const pc = pitch % 12;
  if (LETTERS.includes(pc)) return { step: stepOf(pitch), name: NAMES[LETTERS.indexOf(pc)] };
  const [below, above] = [stepOf(pitch - 1), stepOf(pitch + 1)];
  const flat = near === above ? true : near === below ? false : flats;
  const step = flat ? above : below;
  return { step, name: `${NAMES[step % 7]}${flat ? '♭' : '♯'}` };
}
const isFlatKey = (song: Song) => /^[A-G]b|^F( |$)|^(D|G|C) minor/.test(song.key ?? '');

/**
 * Writes a small ♭ or ♯ before the notes that are flat or sharp only because of an earlier sign (at the start of the line, or
 * in the bar), where the eyes are when the note is played.
 */
export function drawReminders(host: Element, byNote: ReadonlyMap<string, GraphicalNote[]>, ids: readonly string[]) {
  for (const e of host.querySelectorAll('[data-reminder]')) e.remove();
  for (const id of ids) for (const g of byNote.get(id) ?? []) {
    try {
      const half = g.sourceNote.Pitch?.AccidentalHalfTones ?? 0;
      const printed = g.DrawnAccidental;
      if (Math.abs(half) !== 1 || (printed !== undefined && printed !== NO_ACCIDENTAL)) continue;
      const head = headOf(g);
      if (!head) continue;
      const b = head.getBBox();
      head.ownerSVGElement?.appendChild(el('text', { x: b.x - 2, y: b.y + b.height / 2 + 5, 'data-reminder': id, 'text-anchor': 'end', style: 'fill:#1d4ed8;stroke:#fff;stroke-width:3;paint-order:stroke;font:700 17px system-ui,sans-serif' }, half < 0 ? '♭' : '♯'));
    } catch {
      // note not drawn: ignore
    }
  }
}

/** The name of a key as this song writes it, without the octave. */
export const nameIn = (song: Song, pitch: number) => spell(pitch, keyFifths(song.key).fifths < 0).name;

/** What to say to somebody who played the key next to the right one. */
export function slipText(song: Song, played: number, wanted: number): string {
  const { fifths } = keyFifths(song.key);
  const flat = fifths < 0;
  const letters = flat ? 'BEADGCF'.slice(0, -fifths) : 'FCGDAEB'.slice(0, fifths);
  const inKey = (pitch: number) => {
    const s = spell(pitch, flat);
    return s.name.length > 1 && letters.includes(s.name[0]);
  };
  // a black key that is not in the key signature most likely has the letter of the white key played for it
  const name = (pitch: number, other: number) => spell(pitch, flat, inKey(pitch) ? undefined : spell(other, flat).step).name;
  const [was, is] = [name(played, wanted), name(wanted, played)];
  const missed = inKey(wanted) && was === is[0];
  return `You played ${was}. Here it is ${is}${missed ? `: the ${is[1]} at the start of the line counts for every ${was}` : ''}.`;
}

/** Draws the keys that were played by mistake as red notes with their name, beside the note they were played for. */
export function drawPlayed(host: Element, song: Song, byNote: ReadonlyMap<string, GraphicalNote[]>, marks: readonly PlayedMark[]) {
  const drawn = new Map([...host.querySelectorAll<SVGElement>('[data-played]')].map((e) => [Number(e.dataset.played), e]));
  const fade = (e: SVGElement, offMs: number) => {
    if (!e.classList.contains('pr-fading')) e.style.animationDelay = `${Math.min(0, offMs - performance.now())}ms`;
    e.classList.add('pr-fading');
  };
  for (const [id, e] of drawn) if (!marks.some((m) => m.id === id)) e.remove();
  for (const m of marks) {
    const old = drawn.get(m.id);
    if (old) {
      if (m.offMs !== undefined) fade(old, m.offMs);
      continue;
    }
    if (m.offMs !== undefined && performance.now() - m.offMs > FADE_MS) continue;
    try {
      const nearest = (hand?: Hand): { n: ScoreNote; g: GraphicalNote } | undefined => {
        let best: ScoreNote | undefined;
        for (const n of song.notes) if ((!hand || n.hand === hand) && byNote.has(n.id) && (!best || Math.abs(n.onsetBeats - m.beat) < Math.abs(best.onsetBeats - m.beat) - 1e-6)) best = n;
        return best && { n: best, g: byNote.get(best.id)![0] };
      };
      const at = nearest();
      const atHead = at && headOf(at.g);
      const svg = atHead?.ownerSVGElement;
      if (!at || !atHead || !svg) continue;
      // on the staff where this key is closest to what is written, in the same line of music
      const system = measureOf(at.g).ParentMusicSystem;
      const refs = (m.hand ? [nearest(m.hand) ?? at] : [nearest('R'), nearest('L'), at]).filter((r) => !!r && measureOf(r.g).ParentMusicSystem === system) as { n: ScoreNote; g: GraphicalNote }[];
      const ref = refs.reduce((a, r) => (Math.abs(r.n.pitch - m.pitch) < Math.abs(a.n.pitch - m.pitch) ? r : a));
      const refHead = headOf(ref.g);
      if (!refHead) continue;
      const accidental = ref.g.sourceNote.Pitch?.AccidentalHalfTones ?? 0;
      const written = stepOf(ref.n.pitch - accidental);
      // beside a sharp, a flat on the same line would only confuse
      const { step, name } = spell(m.pitch, isFlatKey(song), accidental > 0 ? undefined : written);
      const rb = refHead.getBBox();
      const top = staffTop(ref.g);
      const bottom = top + 4 * SPACE;
      const edge = (MAX_OFF_STAFF * SPACE) / 2;
      const y = Math.min(bottom + edge, Math.max(top - edge, rb.y + rb.height / 2 - ((step - written) * SPACE) / 2));
      const ab = atHead.getBBox();
      const x = ab.x + ab.width * 1.5 + 4;
      const colour = STATUS_COLOURS.wrong;
      const out = el('g', { 'data-played': m.id, style: `--fade:${FADE_MS}ms` });
      const ledger = (ly: number) => out.appendChild(el('path', { d: `M${x - 10} ${ly}H${x + 10}`, style: `stroke:${colour};stroke-width:1.2` }));
      for (let ly = top - SPACE; ly >= y - 1; ly -= SPACE) ledger(ly);
      for (let ly = bottom + SPACE; ly <= y + 1; ly += SPACE) ledger(ly);
      out.appendChild(el('ellipse', { cx: x, cy: y, rx: 6.4, ry: 4.6, transform: `rotate(-20 ${x} ${y})`, style: `fill:${colour};stroke:none` }));
      // names stand to the right, so those of a whole chord can be read
      out.appendChild(el('text', { x: x + 11, y: y + 4, style: `fill:${colour};stroke:#fff;stroke-width:3;paint-order:stroke;font:700 11px system-ui,sans-serif` }, name));
      if (m.offMs !== undefined) fade(out, m.offMs);
      svg.appendChild(out);
    } catch {
      // not drawn: the crossed-out note still shows the slip
    }
  }
}
