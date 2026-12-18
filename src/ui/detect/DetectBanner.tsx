import type { CSSProperties } from 'react';
import type { HandsSetting, Song } from '../../core/types';
import type { DetectCandidate, TrackerResult } from '../../detect/tracker';

export type SongLookup = ReadonlyMap<string, Song> | Readonly<Record<string, Song>> | ((id: string) => Song | undefined);

export type DetectBannerProps = {
  result: TrackerResult;
  songs: SongLookup;
  onSelect: (songId: string, measure: number) => void;
  /** Below this confidence the banner keeps saying "Listening…". Default 0.25. */
  minConfidence?: number;
};

function lookup(songs: SongLookup, id: string): Song | undefined {
  if (typeof songs === 'function') return songs(id);
  if (songs instanceof Map) return songs.get(id);
  return (songs as Record<string, Song>)[id];
}

const HANDS: Record<HandsSetting, string> = { both: '', R: ' (right hand)', L: ' (left hand)' };

const s: Record<string, CSSProperties> = {
  bar: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '8px 12px', borderRadius: 8, background: '#f3f5f8', border: '1px solid #dde2ea', fontFamily: 'system-ui, sans-serif', fontSize: 14 },
  dot: { width: 8, height: 8, borderRadius: 4, background: '#9aa4b2' },
  live: { width: 8, height: 8, borderRadius: 4, background: '#2e9d5b' },
  title: { fontWeight: 600 },
  meter: { width: 60, height: 6, borderRadius: 3, background: '#dde2ea', overflow: 'hidden' },
  alt: { color: '#5b6472', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' },
  link: { border: 'none', background: 'none', padding: 0, color: '#2f5fb3', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' },
  button: { marginLeft: 'auto', padding: '4px 12px', borderRadius: 6, border: '1px solid #2f5fb3', background: '#2f5fb3', color: '#fff', cursor: 'pointer', font: 'inherit' },
};

/** "Listening…" / "Playing: <title>, bar N" with confidence, alternatives and a "Practise this" button. */
export function DetectBanner({ result, songs, onSelect, minConfidence = 0.25 }: DetectBannerProps) {
  const song = result.songId ? lookup(songs, result.songId) : undefined;
  if (!song || result.measure === undefined || result.confidence < minConfidence) {
    return (
      <div style={s.bar} role="status" aria-live="polite">
        <span style={s.dot} aria-hidden />
        <span>Listening…</span>
      </div>
    );
  }
  const pct = Math.round(result.confidence * 100);
  const label = (c: DetectCandidate) => {
    const t = lookup(songs, c.songId)?.title ?? c.songId;
    return c.songId === song.id ? `bar ${c.measure}` : `${t}, bar ${c.measure}`;
  };
  // equally good places first (repeats, shared openings), then other candidates
  const alts: DetectCandidate[] = [];
  for (const c of [...(result.ambiguousWith ?? []), ...result.candidates]) {
    if (c.songId === song.id && c.measure === result.measure) continue;
    if (alts.some((a) => a.songId === c.songId && a.measure === c.measure)) continue;
    alts.push(c);
  }
  return (
    <div style={s.bar} role="status" aria-live="polite">
      <span style={s.live} aria-hidden />
      <span>
        Playing: <span style={s.title}>{song.title}</span>, bar {result.measure}
        {HANDS[result.hands ?? 'both']}
      </span>
      <span title={`Confidence ${pct}%`} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={s.meter} aria-hidden>
          <span style={{ display: 'block', height: '100%', width: `${pct}%`, background: pct >= 60 ? '#2e9d5b' : '#d29b22' }} />
        </span>
        <span>{pct}%</span>
      </span>
      {alts.length > 0 && (
        <span style={s.alt}>
          or
          {alts.slice(0, 2).map((c) => (
            <button key={`${c.songId}:${c.measure}`} type="button" style={s.link} onClick={() => onSelect(c.songId, c.measure)}>
              {label(c)}
            </button>
          ))}
        </span>
      )}
      <button type="button" style={s.button} onClick={() => onSelect(song.id, result.measure!)}>
        Practise this
      </button>
    </div>
  );
}
