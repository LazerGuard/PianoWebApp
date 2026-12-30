// Falling-notes piano roll with an 88-key keyboard, drawn on a canvas at display refresh rate.
import { useEffect, useRef, type MouseEvent } from 'react';
import type { HandsSetting, MatchResultKind, Song } from '../../core/types';
import { HAND_COLOURS, HIGH, LOW, STATUS_COLOURS_DARK, keyboardLayout, type KeyGeom } from './rollLayout';

export type RollFrame = {
  beat: number; // current score position in quarter beats
  pressed: ReadonlySet<number>; // MIDI pitches currently held
  expected: readonly number[]; // pitches the player should play now
  noteStatus: Readonly<Record<string, MatchResultKind>>;
};

/** Smallest height of one beat, so notes stay readable when the roll is low. */
const MIN_PX_PER_BEAT = 20;

export type PianoRollViewProps = {
  song: Song;
  hands: HandsSetting;
  /** Called every animation frame; keep it cheap (read refs). */
  getFrame: () => RollFrame;
  lookaheadBeats?: number; // how much music is visible above the keyboard (default 8; less when the roll is low)
  loop?: [number, number];
  /** A bar was clicked or tapped (its number). */
  onPickBar?(measure: number): void;
};

export function PianoRollView({ song, hands, getFrame, lookaheadBeats = 8, loop, onPickBar }: PianoRollViewProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const getFrameRef = useRef(getFrame);
  const drawnRef = useRef({ beat: 0, rollH: 0, ppb: 1 }); // what the last frame showed
  useEffect(() => {
    getFrameRef.current = getFrame;
  }, [getFrame]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let width = 0;
    let height = 0; // set by the stylesheet (.pr-roll)
    let geom: KeyGeom[] = [];
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      width = wrap.clientWidth;
      height = wrap.clientHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      geom = keyboardLayout(width);
    };
    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : undefined;
    ro?.observe(wrap);

    const notes = song.notes.filter((n) => !n.tiedFromPrevious);
    const loopRange = loop
      ? [song.measures.find((m) => m.index === loop[0])?.startBeats, (() => { const m = song.measures.find((x) => x.index === loop[1]); return m ? m.startBeats + m.lengthBeats : undefined; })()]
      : undefined;

    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const f = getFrameRef.current();
      const kbH = Math.min(110, Math.max(60, height * 0.28));
      const rollH = height - kbH;
      const ppb = Math.max(MIN_PX_PER_BEAT, rollH / lookaheadBeats);
      const topBeat = f.beat + rollH / ppb;
      drawnRef.current = { beat: f.beat, rollH, ppb };
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#111827';
      ctx.fillRect(0, 0, width, rollH);

      // bar lines
      ctx.strokeStyle = '#374151';
      ctx.lineWidth = 1;
      for (const m of song.measures) {
        const y = rollH - (m.startBeats - f.beat) * ppb;
        if (y < 0 || y > rollH) continue;
        ctx.beginPath();
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(width, y + 0.5);
        ctx.stroke();
        ctx.fillStyle = '#d1d5db';
        ctx.font = '13px system-ui, sans-serif';
        ctx.fillText(String(m.index), 4, y - 3);
      }
      if (loopRange && loopRange[0] !== undefined && loopRange[1] !== undefined) {
        ctx.fillStyle = 'rgba(250, 204, 21, 0.06)';
        const y1 = rollH - (loopRange[1] - f.beat) * ppb;
        const y0 = rollH - (loopRange[0] - f.beat) * ppb;
        ctx.fillRect(0, Math.max(0, y1), width, Math.min(rollH, y0) - Math.max(0, y1));
      }

      // falling notes
      for (const n of notes) {
        if (n.onsetBeats + n.durationBeats < f.beat - 0.5 || n.onsetBeats > topBeat) continue;
        const g = geom[n.pitch];
        if (!g) continue;
        const yBottom = rollH - (n.onsetBeats - f.beat) * ppb;
        const h = Math.max(4, n.durationBeats * ppb - 2);
        const active = hands === 'both' || hands === n.hand;
        const status = f.noteStatus[n.id];
        ctx.globalAlpha = active ? 1 : 0.25;
        ctx.fillStyle = HAND_COLOURS[n.hand];
        roundRect(ctx, g.x + 1, yBottom - h, g.w - 2, h, 3);
        ctx.fill();
        if (status) {
          ctx.lineWidth = 3;
          ctx.strokeStyle = STATUS_COLOURS_DARK[status];
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      // now line
      ctx.fillStyle = '#f9fafb';
      ctx.fillRect(0, rollH - 2, width, 2);

      // keyboard
      const expected = new Set(f.expected);
      const drawKey = (p: number) => {
        const g = geom[p];
        const h = g.black ? kbH * 0.62 : kbH;
        let fill = g.black ? '#111' : '#fff';
        if (expected.has(p)) fill = g.black ? '#1e3a8a' : '#bfdbfe';
        if (f.pressed.has(p)) fill = expected.has(p) || f.expected.length === 0 ? '#22c55e' : '#ef4444';
        ctx.fillStyle = fill;
        ctx.fillRect(g.x, rollH, g.w, h);
        ctx.strokeStyle = '#555';
        ctx.lineWidth = 1;
        ctx.strokeRect(g.x + 0.5, rollH + 0.5, g.w - 1, h - 1);
      };
      for (let p = LOW; p <= HIGH; p++) if (!geom[p].black) drawKey(p);
      for (let p = LOW; p <= HIGH; p++) if (geom[p].black) drawKey(p);
      // C labels
      ctx.fillStyle = '#374151';
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      for (let p = 24; p <= HIGH; p += 12) ctx.fillText(`C${p / 12 - 1}`, geom[p].x + geom[p].w / 2, height - 5);
      ctx.textAlign = 'start';
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [song, hands, lookaheadBeats, loop]);

  const pick = (e: MouseEvent) => {
    const { beat, rollH, ppb } = drawnRef.current;
    const up = rollH - (e.clientY - wrapRef.current!.getBoundingClientRect().top);
    if (up < 0) return; // on the keyboard
    const at = beat + up / ppb;
    const bar = song.measures.find((m) => at >= m.startBeats && at < m.startBeats + m.lengthBeats);
    if (bar) onPickBar?.(bar.index);
  };

  return (
    <div className={`pr-roll ${onPickBar ? 'pick' : ''}`} ref={wrapRef} onClick={onPickBar && pick}>
      <canvas ref={canvasRef} aria-label="Piano roll and keyboard" />
    </div>
  );
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
