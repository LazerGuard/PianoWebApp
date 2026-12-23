// Notation view: renders song.musicXml with OpenSheetMusicDisplay, moves the cursor and colours judged notes.
import { useEffect, useRef, useState } from 'react';
import type { GraphicalNote, OpenSheetMusicDisplay, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import type { MatchResultKind, Song } from '../../core/types';
import { buildOsmdNoteMap, type OsmdMap } from './osmdNoteMap';
import { STATUS_COLOURS } from './rollLayout';

export type SheetMusicViewProps = {
  song: Song;
  /** Score position (quarter beats) of the next note to play; the cursor snaps to the step at or after it. */
  cursorBeat: number;
  noteStatus: Readonly<Record<string, MatchResultKind>>;
  /** Change to clear all colours (e.g. a new loop pass or a new session). */
  colourEpoch?: number;
  zoom?: number;
  /** Bars to mark (first and last bar number). */
  highlight?: readonly [number, number];
};

export function SheetMusicView({ song, cursorBeat, noteStatus, colourEpoch = 0, zoom = 1.05, highlight }: SheetMusicViewProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const mapRef = useRef<OsmdMap | null>(null);
  const stepRef = useRef(0);
  const systemRef = useRef(''); // the system the sheet was last scrolled to
  const colouredRef = useRef(new Map<string, string>());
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
    const system = `${renderGen}:${cursor.cursorElement?.style.top}`;
    if (system === systemRef.current) return;
    const relaid = !systemRef.current.startsWith(`${renderGen}:`);
    systemRef.current = system;
    scrollToSystem(boxRef.current, cursor.cursorElement, !relaid);
  }, [cursorBeat, renderGen]);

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
      cross(g, false);
    }
    colouredRef.current.clear();
  }, [colourEpoch, renderGen]);

  // Colour judged notes (only the ones that changed).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const [id, kind] of Object.entries(noteStatus)) {
      const colour = STATUS_COLOURS[kind];
      if (colouredRef.current.get(id) === colour) continue;
      const gs = map.byNote.get(id);
      if (!gs) continue;
      for (const g of gs) {
        paint(g, colour);
        cross(g, kind === 'wrong' || kind === 'missed');
      }
      colouredRef.current.set(id, colour);
    }
  }, [noteStatus, renderGen, colourEpoch]);

  return (
    <div className="pr-sheet" ref={boxRef}>
      {status === 'none' && <p className="pr-note">No notation available for this song: use the piano roll.</p>}
      {status === 'loading' && <p className="pr-note">Loading notation…</p>}
      {status === 'error' && <p className="pr-note pr-error">Could not display the notation ({error}). The piano roll still works.</p>}
      {ranges.map((r) => <div key={`${r.left},${r.top}`} className="pr-range" style={r} aria-hidden />)}
      <div ref={hostRef} className="pr-sheet-host" />
    </div>
  );
}

type Box = { left: number; top: number; width: number; height: number };

/** Where the bars from..to stand, one box per line of music, in pixels from the top left of the sheet. */
function barBoxes(osmd: OpenSheetMusicDisplay, song: Song, from: number, to: number): Box[] {
  const UNIT = 10 * osmd.zoom; // OSMD measures in tenths of a staff space
  const STAFF = 4;
  const MARGIN = 2.5;
  const out: Box[] = [];
  song.measures.forEach((m, i) => {
    if (m.index < from || m.index > to) return;
    const staves = (osmd.GraphicSheet?.MeasureList[i] ?? []).filter(Boolean);
    if (!staves.length) return;
    const pos = staves.map((s) => s.PositionAndShape);
    const left = pos[0].AbsolutePosition.x * UNIT;
    const width = pos[0].Size.width * UNIT;
    const top = (Math.min(...pos.map((p) => p.AbsolutePosition.y)) - MARGIN) * UNIT;
    const height = (Math.max(...pos.map((p) => p.AbsolutePosition.y)) + STAFF + MARGIN) * UNIT - top;
    const last = out[out.length - 1];
    if (last && Math.abs(last.top - top) < 1) last.width = left + width - last.left;
    else out.push({ left, top, width, height });
  });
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

/** Cross out a wrong or missed note, so it does not rely on colour alone. */
function cross(g: GraphicalNote, on: boolean) {
  try {
    const v = g as VexFlowGraphicalNote;
    const heads = v.getNoteheadSVGs?.() ?? [];
    const head = (heads[v.vfnoteIndex ?? 0] ?? heads[0]) as unknown as SVGGraphicsElement | undefined;
    const parent = head?.parentElement;
    if (!head || !parent) return;
    const id = `x${v.vfnoteIndex ?? 0}`;
    const old = parent.querySelector(`:scope > [data-cross="${id}"]`);
    if (!on || old) {
      if (!on) old?.remove();
      return;
    }
    const b = head.getBBox();
    const m = 3;
    const [x1, y1, x2, y2] = [b.x - m, b.y - m, b.x + b.width + m, b.y + b.height + m];
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M${x1} ${y1}L${x2} ${y2}M${x1} ${y2}L${x2} ${y1}`);
    path.setAttribute('data-cross', id);
    path.style.cssText = `stroke:${STATUS_COLOURS.wrong};stroke-width:2;fill:none`;
    parent.appendChild(path);
  } catch {
    // note not drawn: ignore
  }
}
