// Persistence of practice tasks, wired to the sessions saved in IndexedDB.
import { db as defaultDb, type PianoDb } from '../core/db';
import type { PracticeTask, Session } from '../core/types';
import { generateTasks, updateTaskProgress } from './rules';
import { computeBarStats } from './stats';

const sortTasks = (ts: PracticeTask[]) =>
  [...ts].sort((a, b) => (a.status === b.status ? 0 : a.status === 'open' ? -1 : 1) || (b.priority ?? 0) - (a.priority ?? 0) || a.createdAt.localeCompare(b.createdAt));

/** All tasks of a song: open ones first (highest priority first), then done. */
export async function getTasks(songId: string, d: PianoDb = defaultDb): Promise<PracticeTask[]> {
  return sortTasks(await d.tasks.where('songId').equals(songId).toArray());
}

/** Add tasks (e.g. from the AI plan). */
export async function addTasks(tasks: PracticeTask[], d: PianoDb = defaultDb): Promise<void> {
  await d.tasks.bulkPut(tasks);
}

/**
 * Call after a session has been saved: advances progress on open tasks, then adds new tasks
 * from the latest statistics. Returns all tasks of the song.
 */
export async function refreshTasksAfterSession(session: Session, d: PianoDb = defaultDb, now = new Date().toISOString()): Promise<PracticeTask[]> {
  const songId = session.songId;
  if (!songId) return [];
  const song = await d.songs.get(songId);
  if (!song) return [];
  const stored = await d.sessions.where('songId').equals(songId).toArray();
  const sessions = stored.some((s) => s.id === session.id) ? stored : [...stored, session];
  const before = await d.tasks.where('songId').equals(songId).toArray();
  const progressed = updateTaskProgress(before, session, song);
  const changed = progressed.filter((t, i) => t !== before[i]);
  const fresh = generateTasks(song, computeBarStats(song, sessions), progressed, now);
  await d.tasks.bulkPut([...changed, ...fresh]);
  return sortTasks([...progressed, ...fresh]);
}

async function patch(id: string, change: (t: PracticeTask) => PracticeTask, d: PianoDb) {
  const t = await d.tasks.get(id);
  if (t) await d.tasks.put(change(t));
}

export const markDone = (id: string, d: PianoDb = defaultDb, now = new Date().toISOString()) =>
  patch(id, (t) => ({ ...t, status: 'done', doneAt: now }), d);

/** Hide a task the player does not want; it will not come back for a week. */
export const dismiss = (id: string, d: PianoDb = defaultDb, now = new Date().toISOString()) =>
  patch(id, (t) => ({ ...t, status: 'done', doneAt: now, target: 'dismissed' }), d);
