// Combining the libraries of two linked devices. Both devices run the same merge on the same two libraries and
// must end up with the same result, so mergeLibraries(a, b) and mergeLibraries(b, a) give the same records.
// Nothing is thrown away unless the other copy holds the same thing: a song that was deleted on one device
// only comes back from the other.
import { parseCleanRuns } from '../coach/rules';
import type { PracticeTask, Session, Song } from '../core/types';
import type { LessonSave } from '../lesson/types';

export type SyncData = { songs: Song[]; sessions: Session[]; tasks: PracticeTask[]; lessons: LessonSave[] };
export type Merged = SyncData & {
  /** The same song imported on both devices becomes one: removed id -> id that stays. */
  aliases: Map<string, string>;
};

/** JSON with sorted keys: equal records give equal text, whatever order their fields were set in. */
export function stableJson(x: unknown): string {
  return JSON.stringify(x, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/** The record that wins, whichever side it is on: the higher rank, else a fixed but arbitrary choice. */
function pick<T>(a: T, b: T, rank: (x: T) => string | number): T {
  const [ra, rb] = [rank(a), rank(b)];
  if (ra !== rb) return ra > rb ? a : b;
  return stableJson(a) >= stableJson(b) ? a : b;
}

function union<T>(a: T[], b: T[], key: (x: T) => string, choose: (x: T, y: T) => T): Map<string, T> {
  const out = new Map<string, T>();
  for (const x of [...a, ...b]) {
    const old = out.get(key(x));
    out.set(key(x), old ? choose(old, x) : x);
  }
  return out;
}

/** When the song itself was last edited. A built-in song without updatedAt never was: its createdAt only tells when
 *  this device first loaded the catalog, and it is here because it has tags. */
const songChanged = (s: Song) => s.updatedAt ?? (s.source === 'catalog' ? '' : (s.createdAt ?? ''));
/** Tags are edited apart from the rest of the song: the newer tags win, whichever copy has the newer title or tempo. */
const withTags = (s: Song, t: Song): Song => (t.tagsUpdatedAt === undefined || t === s ? s : { ...s, tags: t.tags, tagsUpdatedAt: t.tagsUpdatedAt });
const older = (a: Song, b: Song) => ((a.createdAt ?? '') === (b.createdAt ?? '') ? a.id < b.id : (a.createdAt ?? '') < (b.createdAt ?? ''));
const contentKey = (s: Song) => stableJson([s.title.trim().toLowerCase(), s.timeSig, s.notes]);

/** Songs that were imported on both devices separately: same title and exactly the same notes under two ids. */
function findAliases(a: Song[], b: Song[]): Map<string, string> {
  const only = (xs: Song[], ys: Song[]) => {
    const other = new Set(ys.map((y) => y.id));
    const out = new Map<string, Song[]>();
    for (const x of xs) {
      if (x.source === 'catalog' || other.has(x.id)) continue;
      const k = contentKey(x);
      out.set(k, [...(out.get(k) ?? []), x].sort((p, q) => (older(p, q) ? -1 : 1)));
    }
    return out;
  };
  const aliases = new Map<string, string>();
  const inB = only(b, a);
  for (const [k, mine] of only(a, b)) {
    (inB.get(k) ?? []).slice(0, mine.length).forEach((theirs, i) => {
      const [keep, drop] = older(mine[i], theirs) ? [mine[i], theirs] : [theirs, mine[i]];
      aliases.set(drop.id, keep.id);
    });
  }
  return aliases;
}

const taskRank = (t: PracticeTask) =>
  t.status === 'done' ? `2 ${t.doneAt ?? ''}` : `1 ${String(parseCleanRuns(t.target).done).padStart(3, '0')} ${String(t.tempoPct).padStart(3, '0')}`;

/** Both devices make their own task for the same weak spot: keep one, and none if it has been finished since. */
function dropDoubleTasks(tasks: PracticeTask[]): PracticeTask[] {
  const groups = new Map<string, PracticeTask[]>();
  for (const t of tasks) {
    const k = `${t.songId}|${t.rule}|${t.hands}|${t.measures.join('-')}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  return [...groups.values()].flatMap((g) => {
    const done = g.filter((t) => t.status === 'done');
    const open = g.filter((t) => t.status === 'open' && !done.some((d) => (d.doneAt ?? '') >= t.createdAt));
    return open.length ? [...done, open.reduce((x, y) => pick(x, y, taskRank))] : done;
  });
}

export function mergeLibraries(a: SyncData, b: SyncData): Merged {
  const aliases = findAliases(a.songs, b.songs);
  const songId = (id: string) => aliases.get(id) ?? id;
  const mapped = <T extends { songId?: string }>(xs: T[]) => xs.map((x) => (x.songId && aliases.has(x.songId) ? { ...x, songId: songId(x.songId) } : x));

  const mapSongs = (xs: Song[]) => xs.map((s) => (aliases.has(s.id) ? { ...s, id: songId(s.id) } : s));
  const songs = union(mapSongs(a.songs), mapSongs(b.songs), (s) => s.id, (x, y) => {
    const s = withTags(pick(x, y, songChanged), pick(x, y, (t) => t.tagsUpdatedAt ?? ''));
    const createdAt = [x.createdAt, y.createdAt].filter((c) => c !== undefined).sort()[0];
    return createdAt === undefined || createdAt === s.createdAt ? s : { ...s, createdAt, ...(songChanged(s) ? { updatedAt: songChanged(s) } : {}) };
  });
  // The jumps are added to a session just after it was saved.
  const sessions = union(mapped(a.sessions), mapped(b.sessions), (s) => s.id, (x, y) => pick(x, y, (s) => (s.jumps?.length ?? 0) + s.matches.length));
  const tasks = union(mapped(a.tasks), mapped(b.tasks), (t) => t.id, (x, y) => pick(x, y, taskRank));
  const lessons = union(mapped(a.lessons), mapped(b.lessons), (l) => l.songId, (x, y) => pick(x, y, (l) => l.updatedAt));
  return { songs: [...songs.values()], sessions: [...sessions.values()], tasks: dropDoubleTasks([...tasks.values()]), lessons: [...lessons.values()], aliases };
}
