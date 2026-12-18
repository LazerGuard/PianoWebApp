// Practise page: song picker, PracticeScreen, the coach's tasks, and live position following.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { refreshTasksAfterSession } from '../../coach/store';
import { taskUsesMetronome } from '../../coach/rules';
import { db } from '../../core/db';
import type { PracticeTask, Session, SessionJump, SessionSettings, Song } from '../../core/types';
import { CoachPanel } from '../coach';
import { useAutoDetect } from '../detect';
import { PracticeScreen, type PracticeMode } from '../practice';
import { subscribeNotes } from './data';
import { jumpsForSession } from './jumps';
import { navigate, routeHref } from './router';
import { SongPicker } from './SongPicker';

type Props = {
  song: Song;
  songs: Song[];
  bar?: number;
  /** Hands the player was recognised playing with (from song detection). */
  hands?: 'L' | 'R' | 'both';
  onPickSong(id: string): void;
  /** A task chosen on another page: started once on arrival. */
  pendingTask?: PracticeTask;
  onPendingTaskUsed?(): void;
};

type Init = { key: number; settings?: Partial<SessionSettings>; metronome?: boolean; label?: string };

const HANDS: Record<string, string> = { L: 'left hand', R: 'right hand', both: 'both hands' };
const lastBarOf = (song: Song) => song.measures[song.measures.length - 1]?.index ?? 1;
const loopFrom = (song: Song, bar: number): [number, number] => {
  const last = lastBarOf(song);
  const a = Math.max(1, Math.min(bar, last));
  return [a, Math.min(last, a + 3)];
};
const barsLabel = ([a, b]: [number, number]) => (a === b ? `bar ${a}` : `bars ${a}–${b}`);

export function PractisePage({ song, songs, bar, hands, onPickSong, pendingTask, onPendingTaskUsed }: Props) {
  const fromBar = (b: number | undefined): Init =>
    b
      ? { key: 0, settings: { loop: loopFrom(song, b), ...(hands ? { hands } : {}) }, label: `Starting from bar ${b}: just keep playing, or choose Wait / Play-along to loop ${barsLabel(loopFrom(song, b))}.` }
      : { key: 0, ...(hands ? { settings: { hands } } : {}) };
  const [init, setInit] = useState<Init>(() => fromBar(bar));
  const [seenFor, setSeenFor] = useState(`${song.id}|${bar ?? ''}|${hands ?? ''}`);
  if (seenFor !== `${song.id}|${bar ?? ''}|${hands ?? ''}`) {
    // A different song or start bar came in through the URL: start fresh.
    setSeenFor(`${song.id}|${bar ?? ''}|${hands ?? ''}`);
    setInit({ ...fromBar(bar), key: init.key + 1 });
  }
  const [running, setRunning] = useState(false);
  // In Follow mode the practice screen follows the player itself.
  const [mode, setMode] = useState<PracticeMode>();
  const [saveNote, setSaveNote] = useState<string>();

  // Position following within this song.
  const jumpLog = useRef<{ wallMs: number; jump: SessionJump }[]>([]);
  const songsForIndex = useMemo(() => [song], [song]);
  const { result } = useAutoDetect(songsForIndex, subscribeNotes, {
    songId: song.id,
    enabled: mode !== undefined && mode !== 'follow',
    onJump: (jump) => {
      jumpLog.current.push({ wallMs: Date.now(), jump });
      if (jumpLog.current.length > 500) jumpLog.current.splice(0, 100);
    },
  });
  const following = !running && result.status === 'tracking' && result.songId === song.id && result.measure !== undefined && result.confidence >= 0.3;

  const startTask = useCallback(
    (t: PracticeTask) => {
      setInit((i) => ({
        key: i.key + 1,
        settings: { mode: t.mode, hands: t.hands, tempoPct: t.tempoPct, loop: t.measures },
        metronome: taskUsesMetronome(t),
        label: `Task: ${barsLabel(t.measures)}, ${HANDS[t.hands]}, ${t.tempoPct}% tempo, ${t.mode === 'wait' ? 'wait mode' : 'play-along'}${taskUsesMetronome(t) ? ', metronome on' : ''}. ${t.reason}`,
      }));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [],
  );

  useEffect(() => {
    if (!pendingTask || pendingTask.songId !== song.id) return;
    startTask(pendingTask);
    onPendingTaskUsed?.();
  }, [pendingTask, song.id, startTask, onPendingTaskUsed]);

  const onSessionSaved = useCallback(async (saved: Session) => {
    let s = saved;
    try {
      const jumps = jumpsForSession(jumpLog.current, s);
      if (jumps.length) {
        s = { ...s, jumps };
        await db.sessions.put(s);
      }
      await refreshTasksAfterSession(s);
      setSaveNote(undefined);
    } catch (e) {
      console.error('Could not update practice tasks', e);
      setSaveNote('The session was saved, but the practice tasks could not be updated.');
    }
  }, []);

  return (
    <div className="app-page app-practise">
      <div className="app-pagebar">
        <SongPicker songs={songs} value={song.id} onChange={onPickSong} />
        <a className="app-link" href={routeHref({ page: 'progress', songId: song.id })}>
          Progress for this song →
        </a>
      </div>
      {init.label && (
        <div className="app-note app-note--task" role="status">
          <span>{init.label}</span>
          <button
            type="button"
            className="app-btn app-btn--quiet"
            onClick={() => (bar ? navigate({ page: 'practise', songId: song.id }, true) : setInit((i) => ({ key: i.key + 1 })))}
          >
            Clear
          </button>
        </div>
      )}
      {following && (
        <div className="app-note app-note--follow" role="status" data-testid="follow-hint">
          <span className="app-live-dot" aria-hidden />
          <span>
            You&apos;re playing <strong>bar {result.measure}</strong>
          </span>
          <button
            type="button"
            className="app-btn app-btn--quiet"
            onClick={() => setInit((i) => ({ key: i.key + 1, settings: { mode: mode === 'playalong' ? 'playalong' : 'wait', loop: loopFrom(song, result.measure!) }, label: `Looping ${barsLabel(loopFrom(song, result.measure!))}` }))}
          >
            Loop from here
          </button>
        </div>
      )}
      {saveNote && <div className="app-note app-note--warn">{saveNote}</div>}
      <div className="app-practise-grid">
        <div className="app-practise-main">
          <PracticeScreen
            key={`${song.id}:${init.key}`}
            song={song}
            initialSettings={init.settings}
            initialMetronome={init.metronome}
            onSessionSaved={onSessionSaved}
            onRunningChange={setRunning}
            onModeChange={setMode}
          />
        </div>
        <aside className="app-practise-side">
          <CoachPanel song={song} onStartTask={startTask} />
        </aside>
      </div>
    </div>
  );
}
