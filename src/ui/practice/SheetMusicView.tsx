// Notation view: renders song.musicXml with OpenSheetMusicDisplay, moves the cursor and colours judged notes.
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { GraphicalNote, OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import type { MatchResultKind, Song } from '../../core/types';
import { buildOsmdNoteMap, type OsmdMap } from './osmdNoteMap';
import { barAt, type BarBox, type Box } from './pickBar';
import { STATUS_COLOURS } from './rollLayout';
import { drawPlayed, drawReminders, markNote, type PlayedMark } from './sheetMarks';

export type SheetMusicViewProps = {
  song: Song;
  /** Score position (quarter beats) of the next note to play; the cursor snaps to the step at or after it. */
  cursorBeat: number;
  noteStatus: Readonly<Record<string, MatchResultKind>>;
  /** Change to clear all colours (e.g. a new loop pass or a new session). */
  colourEpoch?: number;
  /** Wrong keys to show as red notes. */
  wrongNotes?: readonly PlayedMark[];
  zoom?: number;
  /** Notes (ids) to remind of a flat or sharp that is not written beside them. */
  remind?: readonly string[];
  /** Bars to mark (first and last bar number). */
  highlight?: readonly [number, number];
  /** Note at the end of the marked bars, such as where it goes on from there. `strong`: now. */
  highlightNote?: { text: string; strong: boolean };
  /** A bar was clicked or tapped (its number). */
  onPickBar?(measure: number): void;
  /** Change to scroll the cursor into view, also when it has not moved. */
  showCursor?: number;
};

export function SheetMusicView({ song, cursorBeat, noteStatus, wrongNotes, remind, colourEpoch = 0, zoom = 1.05, highlight, highlightNote, onPickBar, showCursor = 0 }: SheetMusicViewProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const mapRef = useRef<OsmdMap | null>(null);
  const stepRef = useRef(0);
  const systemRef = useRef(''); // the system the sheet was last scrolled to
  const colouredRef = useRef(new Map<string, MatchResultKind>());
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'none'>(song.musicXml ? 'loading' : 'none');
  const [error, setError] = useState<string>();
  const [renderGen, setRenderGen] = useState(0);

  // Load and render.
  useEffect(() => {
    const host = hostRef.current;
    if (!song.musicXml || !host) {
      setStatus('none');
      return;
    }
    let cancelled = false;
    setStatus('loading');
    let ro: ResizeObserver | undefined;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      try {
        const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
        if (cancelled) return;
        host.innerHTML = '';
        const osmd = new OpenSheetMusicDisplay(host, {
          autoResize: false, // we re-render ourselves so the note map stays valid
          backend: 'svg',
          drawTitle: false,
          drawComposer: false,
          drawCredits: false,
          drawPartNames: false,
          followCursor: false, // OSMD would scroll the whole page; we scroll our own container
          cursorsOptions: [{ type: 0, color: '#2563eb', alpha: 0.4, follow: false }],
        });
        await osmd.load(song.musicXml!);
        if (cancelled) return;
        osmd.Zoom = zoom;
        osmd.render();
        osmd.cursor.show();
        osmdRef.current = osmd;
        mapRef.current = buildOsmdNoteMap(osmd, song.notes);
        stepRef.current = 0;
        colouredRef.current.clear();
        setStatus('ready');
        setRenderGen((g) => g + 1);
        let lastWidth = host.clientWidth;
        ro = new ResizeObserver(() => {
          if (Math.abs(host.clientWidth - lastWidth) < 8) return;
          lastWidth = host.clientWidth;
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => {
            if (cancelled) return;
            osmd.render();
            osmd.cursor.show();
            mapRef.current = buildOsmdNoteMap(osmd, song.notes);
            stepRef.current = 0;
            colouredRef.current.clear();
            setRenderGen((g) => g + 1);
          }, 250);
        });
        ro.observe(host);
      } catch (err) {
        if (cancelled) return;
        console.error(err);
        setError((err as Error)?.message ?? String(err));
        setStatus('error');
      }
    })();
    return () => {
      cancelled = true;
      ro?.disconnect();
      clearTimeout(resizeTimer);
      osmdRef.current?.clear();
      osmdRef.current = null;
      mapRef.current = null;
    };
  }, [song, zoom]);

  // Cursor.
  useEffect(() => {
    const osmd = osmdRef.current;
    const map = mapRef.current;
    if (!osmd || !map || !map.steps.length) return;
    let target = map.steps.findIndex((b) => b >= cursorBeat - 1e-3);
    if (target < 0) target = map.steps.length - 1;
    const cursor = osmd.cursor;
    if (target < stepRef.current) {
      cursor.reset();
      stepRef.current = 0;
    }
    while (stepRef.current < target && !cursor.iterator.EndReached) {
      cursor.next();
      stepRef.current++;
    }
    cursor.update();
    // Scroll only when the cursor moved to another system (or the notation was laid out again).
    const system = `${renderGen}:${cursor.cursorElement?.style.top}:${showCursor}`;
    if (system === systemRef.current) return;
    const relaid = !systemRef.current.startsWith(`${renderGen}:`);
    systemRef.current = system;
    scrollToSystem(boxRef.current, cursor.cursorElement, !relaid);
  }, [cursorBeat, renderGen, showCursor]);

  // Keep the cursor in view when the sheet's own height changes (window resized, a banner appeared).
  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    let height = box.clientHeight;
    const ro = new ResizeObserver(() => {
      if (box.clientHeight === height) return;
      height = box.clientHeight;
      scrollToSystem(box, osmdRef.current?.cursor?.cursorElement, false);
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  // Marked bars: one box per system behind the notes.
  const [ranges, setRanges] = useState<Box[]>([]);
  const from = highlight?.[0];
  const to = highlight?.[1];
  useEffect(() => {
    const osmd = osmdRef.current;
    setRanges(osmd && mapRef.current && from !== undefined && to !== undefined ? barBoxes(osmd, song, from, to) : []);
  }, [song, from, to, renderGen]);

  // Clear colours on a new pass / session.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const id of colouredRef.current.keys()) for (const g of map.byNote.get(id) ?? []) {
      paint(g, '#000000');
      markNote(g, undefined);
    }
    colouredRef.current.clear();
  }, [colourEpoch, renderGen]);

  // Colour judged notes (only the ones that changed).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const [id, kind] of Object.entries(noteStatus)) {
      if (colouredRef.current.get(id) === kind) continue;
      const gs = map.byNote.get(id);
      if (!gs) continue;
      for (const g of gs) {
        paint(g, STATUS_COLOURS[kind]);
        markNote(g, kind);
      }
      colouredRef.current.set(id, kind);
    }
  }, [noteStatus, renderGen, colourEpoch]);

  useEffect(() => {
    if (hostRef.current && mapRef.current) drawReminders(hostRef.current, mapRef.current.byNote, remind ?? []);
  }, [remind, renderGen]);

  // The wrong keys that were played.
  useEffect(() => {
    if (hostRef.current && mapRef.current) drawPlayed(hostRef.current, song, mapRef.current.byNote, wrongNotes ?? []);
  }, [song, wrongNotes, renderGen]);

  const pick = (e: MouseEvent) => {
    const host = hostRef.current?.getBoundingClientRect();
    if (!onPickBar || !osmdRef.current || !mapRef.current || !host) return;
    const bar = barAt(eachBarBox(osmdRef.current, song), e.clientX - host.left, e.clientY - host.top);
    if (bar !== undefined) onPickBar(bar);
  };

  return (
    <div className={`pr-sheet ${onPickBar ? 'pick' : ''}`} ref={boxRef} onClick={onPickBar && pick}>
      {status === 'none' && <p className="pr-note">No notation available for this song: use the piano roll.</p>}
      {status === 'loading' && <p className="pr-note">Loading notation…</p>}
      {status === 'error' && <p className="pr-note pr-error">Could not display the notation ({error}). The piano roll still works.</p>}
      {ranges.map((r) => <div key={`${r.left},${r.top}`} className="pr-range" style={r} aria-hidden />)}
      {highlightNote && ranges.slice(-1).map((r) => (
        <div key="note" className={`pr-range-note ${highlightNote.strong ? 'strong' : ''}`} style={{ left: r.left + r.width, top: r.top + r.height }}>{highlightNote.text}</div>
      ))}
      <div ref={hostRef} className="pr-sheet-host" />
    </div>
  );
}

/** Where each bar stands, in pixels from the top left of the sheet. */
function eachBarBox(osmd: OpenSheetMusicDisplay, song: Song): BarBox[] {
  const UNIT = 10 * osmd.zoom; // OSMD measures in tenths of a staff space
  const STAFF = 4;
  const MARGIN = 2.5;
  const out: BarBox[] = [];
  song.measures.forEach((m, i) => {
    const staves = (osmd.GraphicSheet?.MeasureList[i] ?? []).filter(Boolean);
    if (!staves.length) return;
    const pos = staves.map((s) => s.PositionAndShape);
    const left = pos[0].AbsolutePosition.x * UNIT;
    const width = pos[0].Size.width * UNIT;
    const top = (Math.min(...pos.map((p) => p.AbsolutePosition.y)) - MARGIN) * UNIT;
    const height = (Math.max(...pos.map((p) => p.AbsolutePosition.y)) + STAFF + MARGIN) * UNIT - top;
    out.push({ measure: m.index, left, top, width, height });
  });
  return out;
}

/** Where the bars from..to stand, one box per line of music. */
function barBoxes(osmd: OpenSheetMusicDisplay, song: Song, from: number, to: number): Box[] {
  const out: Box[] = [];
  for (const { measure, left, top, width, height } of eachBarBox(osmd, song)) {
    if (measure < from || measure > to) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last.top - top) < 1) last.width = left + width - last.left;
    else out.push({ left, top, width, height });
  }
  return out;
}

function paint(g: GraphicalNote, colour: string) {
  try {
    g.setColor(colour, { applyToNoteheads: true, applyToStem: true, applyToFlag: true, applyToModifiers: true, applyToLedgerLines: false, applyToBeams: false });
  } catch {
    // canvas backend or note not drawn: ignore
  }
}

/** Scroll the sheet (never the page) so the cursor's system sits about a third of the way down. */
function scrollToSystem(box: HTMLElement | null, cursorEl: HTMLElement | null | undefined, smooth: boolean) {
  if (!box || !cursorEl) return;
  const c = cursorEl.getBoundingClientRect();
  if (!c.height) return;
  const top = box.scrollTop + c.top - box.getBoundingClientRect().top - Math.max(0, box.clientHeight - c.height) / 3;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  box.scrollTo?.({ top: Math.max(0, top), behavior: smooth && !reduced ? 'smooth' : 'auto' });
}
