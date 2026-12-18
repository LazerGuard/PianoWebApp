// Notation view: renders song.musicXml with OpenSheetMusicDisplay, moves the cursor and colours judged notes.
import { useEffect, useRef, useState } from 'react';
import type { GraphicalNote, OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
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
};

export function SheetMusicView({ song, cursorBeat, noteStatus, colourEpoch = 0, zoom = 0.85 }: SheetMusicViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const mapRef = useRef<OsmdMap | null>(null);
  const stepRef = useRef(0);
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
          followCursor: true,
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
  }, [cursorBeat, renderGen]);

  // Clear colours on a new pass / session.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const id of colouredRef.current.keys()) for (const g of map.byNote.get(id) ?? []) paint(g, '#000000');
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
      for (const g of gs) paint(g, colour);
      colouredRef.current.set(id, colour);
    }
  }, [noteStatus, renderGen, colourEpoch]);

  return (
    <div className="pr-sheet">
      {status === 'none' && <p className="pr-note">No notation available for this song: use the piano roll.</p>}
      {status === 'loading' && <p className="pr-note">Loading notation…</p>}
      {status === 'error' && <p className="pr-note pr-error">Could not display the notation ({error}). The piano roll still works.</p>}
      <div ref={hostRef} className="pr-sheet-host" />
    </div>
  );
}

function paint(g: GraphicalNote, colour: string) {
  try {
    g.setColor(colour, { applyToNoteheads: true, applyToStem: true, applyToFlag: true, applyToModifiers: true, applyToLedgerLines: false, applyToBeams: false });
  } catch {
    // canvas backend or note not drawn: ignore
  }
}
