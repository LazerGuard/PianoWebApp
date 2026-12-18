import { liveQuery } from 'dexie';
import { useEffect, useMemo, useState } from 'react';
import { computeBarStats, sessionAccuracy } from '../../coach/stats';
import { db } from '../../core/db';
import type { Session, Song } from '../../core/types';
import './coach.css';

const W = 560, H = 200, PAD = { l: 38, r: 12, t: 12, b: 28 };

/** Red (poor) through amber to green (good). */
function heat(acc: number | null): string {
  if (acc === null) return 'var(--coach-empty, #e5e7eb)';
  const t = Math.max(0, Math.min(1, (acc - 0.5) / 0.5));
  return `hsl(${Math.round(t * 125)} 60% ${Math.round(48 + t * 6)}%)`;
}

export default function ProgressView({ song }: { song: Song }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  useEffect(() => {
    const sub = liveQuery(() => db.sessions.where('songId').equals(song.id).toArray()).subscribe({ next: setSessions, error: () => setSessions([]) });
    return () => sub.unsubscribe();
  }, [song.id]);

  const points = useMemo(
    () => [...sessions].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      .map((s) => ({ s, ...sessionAccuracy(song, s) }))
      .filter((p) => p.accuracy !== null),
    [sessions, song],
  );
  const stats = useMemo(() => computeBarStats(song, sessions), [song, sessions]);

  const x = (i: number) => PAD.l + (points.length <= 1 ? (W - PAD.l - PAD.r) / 2 : (i * (W - PAD.l - PAD.r)) / (points.length - 1));
  const y = (pctVal: number) => PAD.t + (1 - pctVal / 100) * (H - PAD.t - PAD.b);
  const line = (f: (i: number) => number) => points.map((_, i) => `${x(i).toFixed(1)},${y(f(i)).toFixed(1)}`).join(' ');
  const accOf = (i: number) => Math.round((points[i].accuracy ?? 0) * 100);
  const tempoOf = (i: number) => points[i].s.settings.tempoPct;

  return (
    <section className="coach-progress-view" aria-label="Progress">
      <h2 className="coach-title">Progress</h2>
      {points.length === 0 ? (
        <p className="coach-empty">No judged sessions yet. Play the piece to see your progress here.</p>
      ) : (
        <>
          <svg className="coach-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Accuracy and tempo for each session">
            {[0, 25, 50, 75, 100].map((g) => (
              <g key={g}>
                <line x1={PAD.l} x2={W - PAD.r} y1={y(g)} y2={y(g)} className="coach-grid" />
                <text x={PAD.l - 6} y={y(g) + 4} textAnchor="end" className="coach-axis">{g}%</text>
              </g>
            ))}
            <polyline points={line(tempoOf)} className="coach-line coach-line--tempo" />
            <polyline points={line(accOf)} className="coach-line coach-line--acc" />
            {points.map((p, i) => (
              <g key={p.s.id}>
                <circle cx={x(i)} cy={y(accOf(i))} r={4} className="coach-pt coach-pt--acc"><title>{`${new Date(p.s.startedAt).toLocaleString()}: ${accOf(i)}% of notes right at ${tempoOf(i)}% tempo`}</title></circle>
                <circle cx={x(i)} cy={y(tempoOf(i))} r={3} className="coach-pt coach-pt--tempo"><title>{`${tempoOf(i)}% tempo`}</title></circle>
                {(i === 0 || i === points.length - 1) && (
                  <text x={x(i)} y={H - 8} textAnchor={i === 0 && points.length > 1 ? 'start' : 'end'} className="coach-axis">{new Date(p.s.startedAt).toLocaleDateString()}</text>
                )}
              </g>
            ))}
          </svg>
          <div className="coach-legend">
            <span><i className="coach-swatch coach-swatch--acc" /> Accuracy</span>
            <span><i className="coach-swatch coach-swatch--tempo" /> Tempo</span>
          </div>
        </>
      )}

      <h3 className="coach-subtitle">Bar by bar</h3>
      <div className="coach-heat" role="list">
        {stats.bars.map((b) => {
          const a = b.both.accuracy;
          const tip = a === null
            ? `Bar ${b.measure}: not played yet`
            : `Bar ${b.measure}: ${Math.round(a * 100)}% right (${b.both.missed.toFixed(0)} missed, ${b.both.wrong.toFixed(0)} wrong)` +
              (b.both.timingMean !== null ? `, timing ${b.both.timingMean >= 0 ? '+' : ''}${Math.round(b.both.timingMean)} ms \u00b1${Math.round(b.both.timingStd ?? 0)}` : '') +
              (b.both.hesitations >= 0.5 ? `, ${b.both.hesitations.toFixed(1)} hesitations` : '') +
              (b.replays >= 0.5 ? `, replayed ${b.replays.toFixed(1)}x` : '');
          return (
            <div key={b.measure} role="listitem" className="coach-cell" style={{ background: heat(a) }} title={tip} aria-label={tip}>
              <span className="coach-cell__n">{b.measure}</span>
              <span className="coach-cell__v">{a === null ? '' : Math.round(a * 100)}</span>
            </div>
          );
        })}
      </div>
      <p className="coach-note">Based on your last {stats.sessionsUsed || 0} sessions, newest counting most.</p>
    </section>
  );
}
