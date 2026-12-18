import Dexie, { type EntityTable } from 'dexie';
import type { PracticeTask, Session, Song } from './types';

export class PianoDb extends Dexie {
  songs!: EntityTable<Song, 'id'>;
  sessions!: EntityTable<Session, 'id'>;
  tasks!: EntityTable<PracticeTask, 'id'>;
  constructor(name = 'piano-practice') {
    super(name);
    this.version(1).stores({
      songs: 'id, title, source, level',
      sessions: 'id, songId, startedAt',
      tasks: 'id, songId, status',
    });
  }
}

export const db = new PianoDb();

export const newId = (prefix = '') =>
  prefix + (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36));

export type LibraryExport = { version: 1; exportedAt: string; songs: Song[]; sessions: Session[]; tasks: PracticeTask[] };

export async function exportAll(d: PianoDb = db): Promise<LibraryExport> {
  return { version: 1, exportedAt: new Date().toISOString(), songs: await d.songs.toArray(), sessions: await d.sessions.toArray(), tasks: await d.tasks.toArray() };
}

export async function importAll(data: LibraryExport, d: PianoDb = db): Promise<void> {
  await d.transaction('rw', d.songs, d.sessions, d.tasks, async () => {
    await d.songs.bulkPut(data.songs);
    await d.sessions.bulkPut(data.sessions);
    await d.tasks.bulkPut(data.tasks);
  });
}
