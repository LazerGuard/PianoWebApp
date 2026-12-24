// A slim piano keyboard that shows which keys come next, and every key that is down: proof that it was heard.
import { useMemo, useState } from 'react';
import { pitchName } from '../../core/music';
import { nameIn, nameOfSlip } from '../../core/spelling';
import type { WrongNote } from '../../lesson/runner';
import type { Song } from '../../core/types';

const isBlack = (p: number) => [1, 3, 6, 8, 10].includes(p % 12);

export function KeyHint({ song, keys, strong, pressed, wrong }: { song: Song; keys: readonly number[]; strong: boolean; pressed: readonly number[]; /** A wrong key stays red for a moment after it was let go: most are only touched. */ wrong: readonly WrongNote[] }) {
  const own = useMemo(() => {
    const ps = song.notes.map((n) => n.pitch);
    // whole octaves around the piece, so the keys keep their place
    return { from: Math.floor(Math.min(...ps) / 12) * 12, to: Math.floor(Math.max(...ps) / 12) * 12 + 11 };
  }, [song]);
  // keys outside the piece make the keyboard longer, and it stays that long
  const [range, setRange] = useState(own);
  const from = Math.min(own.from, range.from, ...pressed.map((p) => Math.floor(p / 12) * 12));
  const to = Math.max(own.to, range.to, ...pressed.map((p) => Math.floor(p / 12) * 12 + 11));
  if (from !== range.from || to !== range.to) setRange({ from, to });
  const whites: number[] = [];
  const blacks: { p: number; x: number }[] = [];
  for (let p = from; p <= to; p++) {
    if (isBlack(p)) blacks.push({ p, x: whites.length - 0.3 });
    else whites.push(p);
  }
  const held = new Map(wrong.filter((w) => w.offMs === undefined).map((w) => [w.pitch, w]));
  const letGo = wrong.filter((w) => w.offMs !== undefined && !pressed.includes(w.pitch) && w.pitch >= from && w.pitch <= to);
  const on = new Set(keys);
  const hint = strong ? '#f59e0b' : '#93b4f5';
  const fillOf = (p: number, plain: string) => (pressed.includes(p) ? (held.has(p) ? '#dc2626' : '#1d4ed8') : on.has(p) ? hint : plain);
  const centre = (p: number) => ((isBlack(p) ? blacks.find((b) => b.p === p)!.x + 0.3 : whites.indexOf(p) + 0.5) / whites.length) * 100;
  return (
    <div className="ls-keys">
    <svg viewBox={`0 0 ${whites.length} 4.4`} preserveAspectRatio="none" role="img" aria-label={keys.length ? `Next: ${keys.map(pitchName).join(' + ')}` : 'Keyboard'}>
      {whites.map((p, i) => <rect key={p} x={i} y={0} width={1} height={4.4} fill={fillOf(p, '#fff')} stroke="#8b94a5" strokeWidth={0.06} />)}
      {blacks.map(({ p, x }) => <rect key={p} x={x} y={0} width={0.6} height={2.7} fill={fillOf(p, '#1d2330')} stroke="#1d2330" strokeWidth={0.06} />)}
      {letGo.map(({ id, pitch: p }) => {
        const black = blacks.find((b) => b.p === p);
        const x = whites.indexOf(p);
        // a white key without its corners, which lie under the black keys
        return black ? <rect key={id} className="let-go" x={black.x} y={0} width={0.6} height={2.7} fill="#dc2626" /> : <rect key={id} className="let-go" x={x} y={2.7} width={1} height={1.7} fill="#dc2626" />;
      })}
    </svg>
      {strong && keys.filter((p) => !pressed.includes(p)).map((p) => <span key={`next${p}`} className="next" style={{ left: `${centre(p)}%` }}>{nameIn(song, p)}</span>)}
      {pressed.map((p) => <span key={p} className={held.has(p) ? 'wrong' : ''} style={{ left: `${centre(p)}%` }}>{held.has(p) ? `✗ ${nameOfSlip(song, held.get(p)!)}` : nameIn(song, p)}</span>)}
      {letGo.map((w) => <span key={`gone${w.id}`} className="wrong let-go" style={{ left: `${centre(w.pitch)}%` }}>✗ {nameOfSlip(song, w)}</span>)}
    </div>
  );
}
