// The Sync button and what came of it; shown in the Library and on the link page while two devices are paired.
import { getLink, useLink, useSync } from '../../link';
import type { Counts } from '../../sync/records';

const plural = (n: number, one: string, many = `${one}s`) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
function describeCounts(c: Counts): string {
  const parts = [...plural(c.songs, 'song'), ...plural(c.sessions, 'practice session'), ...plural(c.tasks, 'task'), ...plural(c.lessons, 'lesson')];
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : (parts[0] ?? '');
}

export function SyncPanel() {
  const link = useLink();
  const sync = useSync();
  if (link.role === 'none') return null;
  const other = link.role === 'host' ? 'iPad' : 'computer';
  const ready = link.role === 'host' ? link.devices > 0 : link.phase === 'connected';
  const running = sync.phase === 'running';
  let text: string;
  if (running) text = sync.total ? `Syncing… ${sync.done} of ${sync.total} received` : 'Syncing…';
  else if (sync.phase === 'failed') text = sync.message;
  else if (sync.phase === 'done') {
    const [here, there] = [describeCounts(sync.here), describeCounts(sync.there)];
    text = here || there ? `Synced.${here ? ` New or updated here: ${here}.` : ''}${there ? ` On the ${other}: ${there}.` : ''}` : 'Synced. Both devices already had everything.';
  } else text = ready ? 'Songs, practice history, tasks and lesson progress from both devices.' : `Open this site on the ${other} to sync.`;
  return (
    <div className="app-sync" data-testid="sync">
      <button type="button" className="app-btn app-btn--primary" disabled={!ready || running} onClick={() => getLink().sync()}>
        {running ? 'Syncing…' : `Sync with ${other}`}
      </button>
      <span role="status" className={sync.phase === 'failed' ? 'app-sync-failed' : 'app-muted'}>{text}</span>
    </div>
  );
}
