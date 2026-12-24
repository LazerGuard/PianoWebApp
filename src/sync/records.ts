// Reading and writing the library for a sync, and the index that tells which records the other device lacks.
import { db as defaultDb, type PianoDb } from '../core/db';
import type { Song } from '../core/types';
import { mergeLibraries, stableJson, type SyncData } from './merge';

export const TABLES = ['songs', 'sessions', 'tasks', 'lessons'] as const;
export type Table = (typeof TABLES)[number];
type RecordOf<T extends Table> = SyncData[T][number];
export type AnyRecord = RecordOf<Table>;
/** Per table: record key -> hash of its contents. */
export type SyncIndex = Record<Table, Record<string, string>>;
export type Counts = Record<Table, number>;

export const keyOf = (t: Table, r: AnyRecord): string => (t === 'lessons' ? (r as RecordOf<'lessons'>).songId : (r as { id: string }).id);

/** cyrb53: two records with the same id and the same hash are taken to be the same. */
export function hash(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Built-in songs are on both devices already; only one whose title, tempo, level or tags were edited takes part. */
const takesPart = (s: Song) => s.source !== 'catalog' || s.updatedAt !== undefined || s.tagsUpdatedAt !== undefined;

export async function readLibrary(d: PianoDb = defaultDb): Promise<SyncData> {
  const [songs, sessions, tasks, lessons] = await Promise.all([d.songs.toArray(), d.sessions.toArray(), d.tasks.toArray(), d.lessons.toArray()]);
  return { songs: songs.filter(takesPart), sessions, tasks, lessons };
}

export function indexOf(data: SyncData): SyncIndex {
  const out: SyncIndex = { songs: {}, sessions: {}, tasks: {}, lessons: {} };
  for (const t of TABLES) out[t] = Object.fromEntries(data[t].map((r) => [keyOf(t, r), hash(stableJson(r))]));
  return out;
}

/** The records of `data` that a device with index `theirs` does not have in the same form. */
export function missingFrom(data: SyncData, mine: SyncIndex, theirs: SyncIndex): [Table, AnyRecord][] {
  return TABLES.flatMap((t) => {
    const their = new Map(Object.entries(theirs[t]));
    return data[t].filter((r) => their.get(keyOf(t, r)) !== mine[t][keyOf(t, r)]).map((r): [Table, AnyRecord] => [t, r]);
  });
}

/** The other device's whole library: what it sent, plus the records both have in the same form. */
export function rebuild(data: SyncData, mine: SyncIndex, theirs: SyncIndex, received: [Table, AnyRecord][]): SyncData {
  const out: SyncData = { songs: [], sessions: [], tasks: [], lessons: [] };
  for (const t of TABLES) {
    const their = new Map(Object.entries(theirs[t]));
    (out[t] as AnyRecord[]).push(...data[t].filter((r) => their.get(keyOf(t, r)) === mine[t][keyOf(t, r)]));
  }
  for (const [t, r] of received) (out[t] as AnyRecord[]).push(r);
  return out;
}

/** Merges the other device's library into this one, all or nothing. Returns how many records are new or changed here. */
export async function applyLibrary(remote: SyncData, d: PianoDb = defaultDb): Promise<{ counts: Counts; aliases: Map<string, string> }> {
  return d.transaction('rw', d.songs, d.sessions, d.tasks, d.lessons, async () => {
    const local = await readLibrary(d); // read again: the player may have practised meanwhile
    const merged = mergeLibraries(local, remote);
    const counts: Counts = { songs: 0, sessions: 0, tasks: 0, lessons: 0 };
    for (const t of TABLES) {
      const before = new Map(local[t].map((r) => [keyOf(t, r), stableJson(r)]));
      const after = new Set(merged[t].map((r) => keyOf(t, r)));
      const puts = merged[t].filter((r) => before.get(keyOf(t, r)) !== stableJson(r));
      const gone = [...before.keys()].filter((k) => !after.has(k));
      counts[t] = puts.length;
      const table = d.table(t);
      if (gone.length) await table.bulkDelete(gone);
      if (puts.length) await table.bulkPut(puts);
    }
    return { counts, aliases: merged.aliases };
  });
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown): x is string => typeof x === 'string' && x.length > 0;
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const pair = (x: unknown): boolean => Array.isArray(x) && x.length === 2 && x.every(num);
const optStr = (x: unknown): boolean => x === undefined || typeof x === 'string';

/** Checks a record from the other device. A broken one would break the pages that show it. */
export function validRecord(t: unknown, r: unknown): [Table, AnyRecord] | undefined {
  if (!isObj(r)) return undefined;
  let ok = false;
  if (t === 'songs') {
    ok = str(r.id) && typeof r.title === 'string' && num(r.tempoBpm) && r.tempoBpm > 0 && pair(r.timeSig)
      && ['catalog', 'musicxml', 'midi', 'photo'].includes(r.source as string) && [r.musicXml, r.composer, r.key, r.createdAt, r.updatedAt, r.tagsUpdatedAt].every(optStr)
      && (r.tags === undefined || (Array.isArray(r.tags) && r.tags.every((x) => typeof x === 'string')))
      && Array.isArray(r.measures) && r.measures.every((m) => isObj(m) && num(m.index) && num(m.startBeats) && num(m.lengthBeats) && pair(m.timeSig))
      && Array.isArray(r.notes) && r.notes.length > 0
      && r.notes.every((n) => isObj(n) && str(n.id) && num(n.pitch) && num(n.onsetBeats) && num(n.durationBeats) && num(n.measure) && (n.hand === 'L' || n.hand === 'R'));
  } else if (t === 'sessions') {
    ok = str(r.id) && optStr(r.songId) && str(r.startedAt) && optStr(r.endedAt) && isObj(r.settings)
      && Array.isArray(r.played) && r.played.every((n) => isObj(n) && num(n.pitch) && num(n.onMs))
      && Array.isArray(r.matches) && r.matches.every((m) => isObj(m) && str(m.result))
      && (r.jumps === undefined || Array.isArray(r.jumps));
  } else if (t === 'tasks') {
    ok = str(r.id) && str(r.songId) && pair(r.measures) && num(r.tempoPct) && str(r.rule) && str(r.createdAt) && typeof r.reason === 'string'
      && ['L', 'R', 'both'].includes(r.hands as string) && (r.status === 'open' || r.status === 'done') && [r.doneAt, r.target].every(optStr);
  } else if (t === 'lessons') {
    ok = str(r.songId) && r.version === 1 && str(r.fingerprint) && str(r.updatedAt) && num(r.wholeTempo)
      && Array.isArray(r.sections) && r.sections.every((s) => isObj(s) && pair(s.bars) && num(s.lastStep));
  }
  return ok ? [t as Table, r as unknown as AnyRecord] : undefined;
}

export function validIndex(x: unknown): SyncIndex | undefined {
  if (!isObj(x)) return undefined;
  return TABLES.every((t) => isObj(x[t]) && Object.values(x[t]).every((h) => typeof h === 'string')) ? (x as SyncIndex) : undefined;
}
