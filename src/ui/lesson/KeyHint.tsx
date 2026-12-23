// A slim piano keyboard that shows which keys come next.
import { useMemo } from 'react';
import { pitchName } from '../../core/music';
import type { Song } from '../../core/types';

const isBlack = (p: number) => [1, 3, 6, 8, 10].includes(p % 12);

export function KeyHint({ song, keys, strong }: { song: Song; keys: readonly number[]; strong: boolean }) {
  const { from, to } = useMemo(() => {
    const ps = song.notes.map((n) => n.pitch);
    // whole octaves around the piece, so the keys keep their place
    return { from: Math.floor(Math.min(...ps) / 12) * 12, to: Math.floor(Math.max(...ps) / 12) * 12 + 11 };
  }, [song]);
  const whites: number[] = [];
  const blacks: { p: number; x: number }[] = [];
  for (let p = from; p <= to; p++) {
    if (isBlack(p)) blacks.push({ p, x: whites.length - 0.3 });
    else whites.push(p);
  }
  const on = new Set(keys);
  const fill = strong ? '#f59e0b' : '#93b4f5';
  return (
    <svg className="ls-keys" viewBox={`0 0 ${whites.length} 4.4`} preserveAspectRatio="none" role="img" aria-label={keys.length ? `Next: ${keys.map(pitchName).join(' + ')}` : 'Keyboard'}>
      {whites.map((p, i) => <rect key={p} x={i} y={0} width={1} height={4.4} fill={on.has(p) ? fill : '#fff'} stroke="#8b94a5" strokeWidth={0.06} />)}
      {blacks.map(({ p, x }) => <rect key={p} x={x} y={0} width={0.6} height={2.7} fill={on.has(p) ? fill : '#1d2330'} stroke="#1d2330" strokeWidth={0.06} />)}
    </svg>
  );
}
