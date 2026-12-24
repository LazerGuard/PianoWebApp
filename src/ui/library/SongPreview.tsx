// The notation of a song as a line that scrolls along while the song plays: rest the mouse on it, or click or tap it.
import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import type { Song } from '../../core/types';
import { cancelPending, startPreview, type Preview } from './previewPlayer';
import { getAudioContext } from '../practice/metronome';
import { barAtX, getStrip, xAtBeat, type Strip } from './sheetStrip';

const HOVER_MS = 450;
/** Where the playing position stands in the visible part, from the left. */
const PLAY_AT = 0.3;

/** With `notes` off it is only a small play button. */
export function SongPreview({ song, notes = true }: { song: Song; notes?: boolean }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [strip, setStrip] = useState<Strip>();
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [blocked, setBlocked] = useState(false);

  const preview = useRef<Preview | undefined>(undefined);
  const byHover = useRef(false); // started by the mouse resting on it: stops when the mouse leaves
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hoverOff = useRef(false); // stopped by hand: stay quiet until the mouse has left
  const starting = useRef(0); // number of the start that waits for sound, 0 if none
  const starts = useRef(0);
  const placed = useRef<number | undefined>(undefined); // where the music last scrolled the strip to
  const leaveThere = useRef(false); // do not scroll back when it stops
  const touch = useRef<{ x: number; y: number } | undefined>(undefined);
  const stripRef = useRef<Strip | undefined>(undefined);

  // Draw only what is on the screen or close to it.
  useEffect(() => {
    if (!rootRef.current || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => setNear(es[es.length - 1].isIntersecting), { rootMargin: '300px 0px' });
    io.observe(rootRef.current);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!near || !notes) return;
    let here = true;
    setFailed(false);
    getStrip(song, () => here).then(
      (s) => here && s && setStrip(s),
      (e) => {
        console.error(`Could not draw the preview of ${song.title}`, e);
        if (here) setFailed(true);
      },
    );
    return () => {
      here = false;
      setStrip(undefined);
    };
    // only the notation matters: a new title or tag must not draw it again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near, notes, song.id, song.musicXml]);

  useEffect(() => {
    stripRef.current = strip;
    if (strip) hostRef.current?.replaceChildren(strip.svg);
  }, [strip]);

  const stop = useCallback(() => {
    clearTimeout(hoverTimer.current);
    if (starting.current) cancelPending();
    starting.current = 0;
    preview.current?.stop();
  }, []);

  // Gone from the screen or from the page: be quiet.
  useEffect(() => {
    if (!near) stop();
  }, [near, stop]);
  useEffect(() => stop, [stop]);

  const play = async (hover: boolean) => {
    clearTimeout(hoverTimer.current);
    byHover.current = hover;
    if (starting.current || preview.current) return;
    const box = boxRef.current;
    const bar = strip && box ? barAtX(song, strip.points, box.scrollLeft) : (song.measures[0]?.index ?? 1);
    const back = box?.scrollLeft ?? 0;
    const mine = ++starts.current;
    starting.current = mine;
    setBlocked(false);
    let frame = 0;
    const p = await startPreview(song, bar, () => {
      cancelAnimationFrame(frame);
      preview.current = undefined;
      setPlaying(false);
      if (boxRef.current && !leaveThere.current) boxRef.current.scrollLeft = back;
    });
    if (starting.current !== mine) { // stopped meanwhile
      if (typeof p === 'object') p.stop();
      return;
    }
    starting.current = 0;
    if (p === undefined) return;
    if (p === 'blocked') {
      setBlocked(true);
      return;
    }
    preview.current = p;
    setPlaying(true);
    placed.current = undefined;
    const follow = () => {
      frame = requestAnimationFrame(follow);
      const b = boxRef.current;
      if (!b || !stripRef.current || !lineRef.current) return;
      if (placed.current !== undefined && Math.abs(b.scrollLeft - placed.current) > 2) { // the user moved it
        hoverOff.current = byHover.current;
        letGo();
        return;
      }
      const x = xAtBeat(stripRef.current.points, p.beat());
      lineRef.current.style.transform = `translateX(${x}px)`;
      b.scrollLeft = Math.max(back, x - b.clientWidth * PLAY_AT);
      placed.current = b.scrollLeft;
    };
    follow();
  };

  const toggle = (button: boolean) => {
    getAudioContext(); // a click allows sound, also for a start that is still waiting for it
    if (preview.current && (button || !byHover.current)) {
      hoverOff.current = true;
      stop();
    } else void play(false); // on the notes also: keep playing what the mouse started, after it leaves
  };

  const onMove = (e: PointerEvent) => {
    // Not when the page scrolls under a mouse that rests.
    if (e.pointerType !== 'mouse' || e.buttons || hoverOff.current || (!e.movementX && !e.movementY)) return;
    if (preview.current || starting.current) return;
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => void play(true), HOVER_MS);
  };
  const onLeave = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    clearTimeout(hoverTimer.current);
    hoverOff.current = false;
    setBlocked(false);
    if (byHover.current) stop();
  };
  /** The user moves the strip: let go of it, and play from there the next time. */
  const letGo = () => {
    leaveThere.current = true;
    stop();
    leaveThere.current = false;
  };

  return (
    <div className={`lib-preview${notes ? '' : ' lib-preview--small'}${playing ? ' lib-preview--on' : ''}`} ref={rootRef} onPointerLeave={onLeave}>
      <button type="button" className="lib-play" aria-label={`${playing ? 'Stop' : 'Listen to'} ${song.title}`} title={playing ? 'Stop' : 'Listen'} onClick={() => toggle(true)}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
          {playing ? <rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor" /> : <path d="M4 2.5v11l9.5-5.5z" fill="currentColor" />}
        </svg>
      </button>
      {notes && <div
        className="lib-strip" ref={boxRef} data-testid="strip" onClick={() => toggle(false)}
        onPointerMove={onMove} onPointerLeave={() => clearTimeout(hoverTimer.current)}
        onTouchStart={(e) => { touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
        onTouchMove={(e) => {
          if (!touch.current || !(preview.current || starting.current)) return;
          const dx = Math.abs(e.touches[0].clientX - touch.current.x);
          if (dx > 6 && dx > Math.abs(e.touches[0].clientY - touch.current.y)) letGo();
        }}
        onWheel={(e) => { if (e.deltaX || e.shiftKey) letGo(); }}
        onPointerDown={(e) => {
          const b = e.currentTarget;
          if (e.pointerType === 'mouse' && e.clientY > b.getBoundingClientRect().top + b.clientHeight) { // the scroll bar
            hoverOff.current = true;
            letGo();
          }
        }}
      >
        {strip ? (
          <div className="lib-strip-music" style={{ width: strip.width, height: strip.height }}>
            <div ref={hostRef} aria-hidden />
            <div ref={lineRef} className="lib-strip-line" hidden={!playing} />
          </div>
        ) : (
          <p className="lib-strip-note">{failed ? 'The notation could not be drawn.' : 'Loading notes…'}</p>
        )}
      </div>}
      {blocked && <span className="lib-strip-hint" role="status">Click to hear it</span>}
    </div>
  );
}
