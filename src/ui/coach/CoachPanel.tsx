import { liveQuery } from 'dexie';
import { useEffect, useState } from 'react';
import { askClaudeForPlan, type CoachPlan } from '../../coach/ai';
import { addTasks, dismiss, markDone } from '../../coach/store';
import { computeBarStats } from '../../coach/stats';
import { parseCleanRuns } from '../../coach/rules';
import { db } from '../../core/db';
import { loadSettings } from '../../core/settings';
import type { PracticeTask, Song } from '../../core/types';
import './coach.css';

const HANDS: Record<PracticeTask['hands'], string> = { L: 'Left hand', R: 'Right hand', both: 'Both hands' };
const bars = (t: PracticeTask) => (t.measures[0] === t.measures[1] ? `Bar ${t.measures[0]}` : `Bars ${t.measures[0]}\u2013${t.measures[1]}`);

function TaskCard({ task, onStart, onDismiss, onDone }: { task: PracticeTask; onStart?: () => void; onDismiss?: () => void; onDone?: () => void }) {
  const { done, need } = parseCleanRuns(task.target);
  return (
    <li className={`coach-task coach-task--${task.status}`}>
      <div className="coach-task__head">
        <strong>{bars(task)}</strong>
        <span className="coach-chip">{HANDS[task.hands]}</span>
        <span className="coach-chip">{task.tempoPct}% tempo</span>
        <span className="coach-chip">{task.mode === 'wait' ? 'Wait mode' : 'Play along'}</span>
        {(task.rule === 'rushing' || task.rule === 'dragging') && <span className="coach-chip">Metronome on</span>}
      </div>
      <p className="coach-task__reason">{task.reason}</p>
      {task.status === 'open' && task.rule !== 'ai-plan' ? (
        <div className="coach-progress" title={`${done} of ${need} clean runs`}>
          {Array.from({ length: need }, (_, i) => <span key={i} className={i < done ? 'coach-dot coach-dot--on' : 'coach-dot'} />)}
          <span className="coach-progress__text">{done}/{need} clean runs</span>
        </div>
      ) : null}
      {task.status === 'open' && (
        <div className="coach-actions">
          {onStart && <button type="button" className="coach-btn coach-btn--primary" onClick={onStart}>Start</button>}
          {onDone && <button type="button" className="coach-btn" onClick={onDone}>Mark done</button>}
          {onDismiss && <button type="button" className="coach-btn coach-btn--quiet" onClick={onDismiss}>Not now</button>}
        </div>
      )}
    </li>
  );
}

export default function CoachPanel({ song, onStartTask }: { song: Song; onStartTask(task: PracticeTask): void }) {
  const [tasks, setTasks] = useState<PracticeTask[]>([]);
  const [plan, setPlan] = useState<CoachPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [aiFailed, setAiFailed] = useState(false);
  const settings = loadSettings();
  const aiReady = settings.aiCoaching && !!settings.anthropicApiKey;

  useEffect(() => {
    const sub = liveQuery(() => db.tasks.where('songId').equals(song.id).toArray()).subscribe({ next: setTasks, error: () => setTasks([]) });
    return () => sub.unsubscribe();
  }, [song.id]);

  const open = tasks.filter((t) => t.status === 'open').sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const done = tasks.filter((t) => t.status === 'done' && t.target !== 'dismissed').sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));

  async function askAi() {
    setBusy(true); setAiFailed(false);
    try {
      const sessions = await db.sessions.where('songId').equals(song.id).toArray();
      const result = await askClaudeForPlan(settings.anthropicApiKey!, song, computeBarStats(song, sessions), open);
      if (result) { await addTasks(result.tasks); setPlan(result); } else setAiFailed(true);
    } finally { setBusy(false); }
  }
  const label = (id: string) => { const t = tasks.find((x) => x.id === id) ?? plan?.tasks.find((x) => x.id === id); return t ? `${bars(t)}, ${HANDS[t.hands].toLowerCase()}` : 'Practice'; };

  return (
    <section className="coach-panel" aria-label="Practice coach">
      <h2 className="coach-title">Practice tasks</h2>
      {open.length === 0 && (
        <p className="coach-empty">{tasks.length === 0 ? 'Play this piece a couple of times and your coach will suggest what to work on.' : 'Nothing to fix right now. Nice work!'}</p>
      )}
      <ul className="coach-list">
        {open.map((t) => (
          <TaskCard key={t.id} task={t} onStart={() => onStartTask(t)} onDone={() => void markDone(t.id)} onDismiss={() => void dismiss(t.id)} />
        ))}
      </ul>

      {aiReady && (
        <div className="coach-ai">
          <button type="button" className="coach-btn" disabled={busy} onClick={() => void askAi()}>
            {busy ? 'Thinking\u2026' : 'Ask AI for a practice plan'}
          </button>
          {aiFailed && <p className="coach-note">Could not get an AI plan just now. Your tasks above still apply.</p>}
          {plan && (
            <div className="coach-plan">
              <p>{plan.explanation}</p>
              <ol>
                {plan.sessionPlan.map((p, i) => <li key={i}><strong>{p.minutes} min</strong> {label(p.taskId)}: {p.what}</li>)}
              </ol>
            </div>
          )}
        </div>
      )}

      {done.length > 0 && (
        <details className="coach-done">
          <summary>Finished ({done.length})</summary>
          <ul className="coach-list">{done.map((t) => <TaskCard key={t.id} task={t} />)}</ul>
        </details>
      )}
    </section>
  );
}
