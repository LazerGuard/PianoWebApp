import type { PracticeTask, Song } from '../../core/types';
import { CoachPanel, ProgressView } from '../coach';
import { routeHref } from './router';
import { SongPicker } from './SongPicker';

type Props = { song?: Song; songs: Song[]; onPickSong(id: string): void; onStartTask(task: PracticeTask): void };

export function ProgressPage({ song, songs, onPickSong, onStartTask }: Props) {
  return (
    <div className="app-page app-progress">
      <div className="app-pagebar">
        <h1 className="app-h1">Tasks &amp; progress</h1>
        <SongPicker songs={songs} value={song?.id} onChange={onPickSong} />
        {song && (
          <a className="app-btn app-btn--primary" href={routeHref({ page: 'practise', songId: song.id })}>
            Practise this song
          </a>
        )}
      </div>
      {!song ? (
        <p className="app-empty">Pick a song to see its practice tasks and how your playing has improved.</p>
      ) : (
        <div className="app-progress-grid">
          <div className="app-card">
            <ProgressView song={song} />
          </div>
          <div className="app-card">
            <CoachPanel song={song} onStartTask={onStartTask} />
          </div>
        </div>
      )}
    </div>
  );
}
