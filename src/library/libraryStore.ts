// Song library persistence and import/export, on top of the Dexie database.
import { db as defaultDb, exportAll, importAll, type LibraryExport, type PianoDb } from '../core/db';
import { parseMusicXml, songToMusicXml, unzipMxl } from '../core/musicxml';
import type { Session, Song } from '../core/types';
import { importMidiFile } from './importMidi';
import { cleanTags } from './tags';

export { catalogEntryToSong, seedCatalog, loadCatalogEntries } from './catalog';

export async function listSongs(d: PianoDb = defaultDb): Promise<Song[]> {
  const songs = await d.songs.toArray();
  return songs.sort((a, b) => a.title.localeCompare(b.title));
}

export async function getSong(id: string, d: PianoDb = defaultDb): Promise<Song | undefined> {
  return d.songs.get(id);
}

export async function saveSong(song: Song, d: PianoDb = defaultDb): Promise<Song> {
  const s = { ...song, createdAt: song.createdAt ?? new Date().toISOString(), updatedAt: new Date().toISOString() };
  await d.songs.put(s);
  return s;
}

/** Delete a song together with its practice sessions, tasks and lesson progress. */
export async function deleteSong(id: string, d: PianoDb = defaultDb): Promise<void> {
  await d.transaction('rw', d.songs, d.sessions, d.tasks, d.lessons, async () => {
    await d.songs.delete(id);
    await d.lessons.delete(id);
    await d.sessions.where('songId').equals(id).delete();
    await d.tasks.where('songId').equals(id).delete();
  });
}

export type SongChanges = { title?: string; tempoBpm?: number; level?: number };

/** Change the tags of a song, starting from the stored ones, so that quick changes in a row all count. */
export async function changeSongTags(id: string, change: (tags: string[]) => string[], d: PianoDb = defaultDb): Promise<void> {
  const n = await d.songs.where('id').equals(id).modify((s) => {
    s.tags = cleanTags(change(s.tags ?? []));
    s.tagsUpdatedAt = new Date().toISOString();
  });
  if (!n) throw new Error('Song not found.');
}

export async function updateSong(id: string, changes: SongChanges, d: PianoDb = defaultDb): Promise<Song> {
  const patch: Partial<Song> = {};
  if (changes.title !== undefined) {
    const t = changes.title.trim();
    if (!t) throw new Error('The title cannot be empty.');
    patch.title = t;
  }
  if (changes.tempoBpm !== undefined) {
    if (!Number.isFinite(changes.tempoBpm) || changes.tempoBpm < 20 || changes.tempoBpm > 400) throw new Error('Tempo must be between 20 and 400 BPM.');
    patch.tempoBpm = Math.round(changes.tempoBpm);
  }
  if (changes.level !== undefined) {
    if (![1, 2, 3, 4, 5].includes(changes.level)) throw new Error('Level must be 1 to 5.');
    patch.level = changes.level;
  }
  patch.updatedAt = new Date().toISOString();
  const n = await d.songs.update(id, patch);
  if (!n && !(await d.songs.get(id))) throw new Error('Song not found.');
  return (await d.songs.get(id))!;
}

export const renameSong = (id: string, title: string, d: PianoDb = defaultDb) => updateSong(id, { title }, d);

// ---------------------------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------------------------

export const IMPORT_EXTENSIONS = ['.musicxml', '.xml', '.mxl', '.mid', '.midi'];

const extOf = (name: string) => (/\.[^.]+$/.exec(name.toLowerCase())?.[0] ?? '');
const baseName = (name: string) => name.replace(/\.[^.]+$/, '');

function decodeText(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  return new TextDecoder('utf-8').decode(buf);
}

async function readBuffer(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Response(file).arrayBuffer();
}

/** Convert a file into a Song without saving it. Throws an Error with a user-readable message. */
export async function songFromFile(file: File): Promise<Song> {
  const ext = extOf(file.name);
  if (!IMPORT_EXTENSIONS.includes(ext)) {
    throw new Error(`Unsupported file type "${ext || file.name}". Use MusicXML (.musicxml, .xml, .mxl) or MIDI (.mid, .midi).`);
  }
  const buf = await readBuffer(file);
  if (!buf.byteLength) throw new Error('The file is empty.');
  let song: Song;
  if (ext === '.mid' || ext === '.midi') {
    song = importMidiFile(buf, file.name);
  } else {
    const xml = ext === '.mxl' ? await unzipMxl(buf) : decodeText(buf);
    song = parseMusicXml(xml, { source: 'musicxml' });
    if (song.title === 'Untitled') song.title = baseName(file.name);
  }
  if (!song.notes.length) throw new Error('No notes were found in this file.');
  return song;
}

/** Import one file into the library. */
export async function importFile(file: File, d: PianoDb = defaultDb): Promise<Song> {
  return saveSong(await songFromFile(file), d);
}

export type ImportResult = { fileName: string; song?: Song; error?: string };

/** Import several files; never throws, reports per-file results. */
export async function importFiles(files: Iterable<File>, d: PianoDb = defaultDb): Promise<ImportResult[]> {
  const out: ImportResult[] = [];
  for (const f of files) {
    try {
      out.push({ fileName: f.name, song: await importFile(f, d) });
    } catch (e) {
      out.push({ fileName: f.name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Export / backup
// ---------------------------------------------------------------------------------------------

export function safeFileName(title: string): string {
  return title.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'song';
}

/** Trigger a browser download. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const songMusicXml = (song: Song): string => song.musicXml ?? songToMusicXml(song);

/** Download a song as MusicXML. */
export function exportSongMusicXml(song: Song): void {
  downloadBlob(new Blob([songMusicXml(song)], { type: 'application/vnd.recordare.musicxml+xml' }), `${safeFileName(song.title)}.musicxml`);
}

export const exportLibrary = (d: PianoDb = defaultDb): Promise<LibraryExport> => exportAll(d);

/** Download the whole library (songs, sessions, tasks) as JSON. */
export async function downloadLibraryBackup(d: PianoDb = defaultDb): Promise<void> {
  const data = await exportLibrary(d);
  downloadBlob(new Blob([JSON.stringify(data)], { type: 'application/json' }), `piano-library-${data.exportedAt.slice(0, 10)}.json`);
}

/** Restore a JSON backup (merging into the existing library: records with the same id are replaced). */
export async function importLibrary(input: string | LibraryExport | Blob, d: PianoDb = defaultDb): Promise<{ songs: number; sessions: number; tasks: number }> {
  let data: unknown = input;
  if (input instanceof Blob) data = decodeText(await readBuffer(input));
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      throw new Error('This backup file is not valid JSON.');
    }
  }
  const x = data as Partial<LibraryExport>;
  if (!x || typeof x !== 'object' || x.version !== 1 || !Array.isArray(x.songs)) throw new Error('This is not a piano library backup (version 1).');
  const clean: LibraryExport = {
    version: 1,
    exportedAt: x.exportedAt ?? new Date().toISOString(),
    songs: x.songs.filter((s) => s && typeof s.id === 'string' && Array.isArray(s.notes)),
    sessions: (x.sessions ?? []).filter((s) => s && typeof s.id === 'string'),
    tasks: (x.tasks ?? []).filter((t) => t && typeof t.id === 'string'),
    lessons: (x.lessons ?? []).filter((l) => l && typeof l.songId === 'string' && Array.isArray(l.sections)),
  };
  await importAll(clean, d);
  return { songs: clean.songs.length, sessions: clean.sessions.length, tasks: clean.tasks.length };
}

// ---------------------------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------------------------

/** (correct + early + late) / expected notes (matches that are not 'extra'); undefined when nothing was expected. */
export function sessionAccuracy(s: Session): number | undefined {
  let expected = 0;
  let hit = 0;
  for (const m of s.matches) {
    if (m.result === 'extra') continue;
    expected++;
    if (m.result === 'correct' || m.result === 'early' || m.result === 'late') hit++;
  }
  return expected ? hit / expected : undefined;
}

export type SongStats = { bestAccuracy?: number; lastPractised?: string; sessionCount: number };

/** Best accuracy (0..1) and last practised date (ISO) per song id. */
export async function songStats(d: PianoDb = defaultDb): Promise<Record<string, SongStats>> {
  const out: Record<string, SongStats> = {};
  await d.sessions.each((s) => {
    if (!s.songId) return;
    const st = (out[s.songId] ??= { sessionCount: 0 });
    st.sessionCount++;
    const acc = sessionAccuracy(s);
    if (acc !== undefined && (st.bestAccuracy === undefined || acc > st.bestAccuracy)) st.bestAccuracy = acc;
    const when = s.endedAt ?? s.startedAt;
    if (when && (!st.lastPractised || when > st.lastPractised)) st.lastPractised = when;
  });
  return out;
}
