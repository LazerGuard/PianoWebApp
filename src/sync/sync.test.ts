import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { PianoDb } from '../core/db';
import { songFromText } from '../core/music';
import type { PracticeTask, Session, Song } from '../core/types';
import type { LessonSave } from '../lesson/types';
import { catalogEntryToSong, loadCatalogEntries } from '../library/catalog';
import { updateSong } from '../library/libraryStore';
import { mergeLibraries, stableJson, type SyncData } from './merge';
import { readLibrary, TABLES, validRecord } from './records';
import { SyncSession, type SyncMessage, type SyncState } from './session';

const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
const song = (id: string, title = id, created = 0, extra: Partial<Song> = {}): Song => ({
  ...songFromText({ id, title, right: 'C4:1 D4:1 E4:2' }), source: 'musicxml', createdAt: at(created), ...extra,
});
const session = (id: string, songId: string, extra: Partial<Session> = {}): Session => ({
  id, songId, startedAt: at(1), endedAt: at(2), played: [{ pitch: 60, velocity: 80, onMs: 1 }], matches: [{ scoreNoteId: 'n1', result: 'correct' }],
  settings: { mode: 'free', hands: 'both', tempoPct: 100 }, ...extra,
});
const task = (id: string, songId: string, extra: Partial<PracticeTask> = {}): PracticeTask => ({
  id, songId, measures: [1, 1], hands: 'both', tempoPct: 70, mode: 'wait', reason: 'r', rule: 'low-accuracy', target: '3 clean runs (0/3)', status: 'open', createdAt: at(1), ...extra,
});
const lesson = (songId: string, updated: number, wholeTempo = 50): LessonSave => ({
  songId, version: 1, fingerprint: 'f', sections: [{ bars: [1, 1], learned: true, lastStep: 1 }], wholeTempo, finished: false, updatedAt: at(updated),
});
const data = (d: Partial<SyncData> = {}): SyncData => ({ songs: [], sessions: [], tasks: [], lessons: [], ...d });
const canon = (d: SyncData) => TABLES.map((t) => (d[t] as unknown[]).map(stableJson).sort());

/** The merge, checked to give the same on both devices and to change nothing when done again. */
function merge(a: SyncData, b: SyncData) {
  const m = mergeLibraries(a, b);
  expect(canon(mergeLibraries(b, a))).toEqual(canon(m));
  const again = mergeLibraries(m, structuredClone(data({ songs: m.songs, sessions: m.sessions, tasks: m.tasks, lessons: m.lessons })));
  expect(canon(again)).toEqual(canon(m));
  return m;
}

describe('mergeLibraries', () => {
  it('keeps everything that is on either device', () => {
    const m = merge(data({ songs: [song('a')], sessions: [session('s1', 'a')] }), data({ songs: [song('b', 'b', 0, { tempoBpm: 77 })], sessions: [session('s2', 'b')] }));
    expect(m.songs.map((s) => s.id).sort()).toEqual(['a', 'b']);
    expect(m.sessions.map((s) => s.id).sort()).toEqual(['s1', 's2']);
  });
  it('takes the newer edit of a song and the newer lesson', () => {
    const m = merge(
      data({ songs: [song('a', 'New name', 0, { updatedAt: at(9) })], lessons: [lesson('a', 1, 90)] }),
      data({ songs: [song('a', 'Old name', 0, { updatedAt: at(5) })], lessons: [lesson('a', 2, 60)] }),
    );
    expect(m.songs[0].title).toBe('New name');
    expect(m.lessons[0].wholeTempo).toBe(60);
  });
  it('joins a song that was imported on both, with its history from both', () => {
    const m = merge(
      data({ songs: [song('pc', 'Tune', 5)], sessions: [session('s1', 'pc')], lessons: [lesson('pc', 3)] }),
      data({ songs: [song('pad', 'tune ', 2)], sessions: [session('s2', 'pad')], tasks: [task('t', 'pad')], lessons: [lesson('pad', 1)] }),
    );
    expect(m.songs.map((s) => s.id)).toEqual(['pad']); // the older one
    expect([...m.aliases]).toEqual([['pc', 'pad']]);
    expect(m.sessions.every((s) => s.songId === 'pad')).toBe(true);
    expect(m.sessions).toHaveLength(2);
    expect(m.lessons).toEqual([lesson('pad', 3)]);
  });
  it('does not join songs with the same title but other notes, or two copies kept on one device', () => {
    const other = { ...song('b', 'Tune'), notes: song('b').notes.slice(1) };
    expect(merge(data({ songs: [song('a', 'Tune')] }), data({ songs: [other] })).songs).toHaveLength(2);
    expect(merge(data({ songs: [song('a', 'Tune'), song('b', 'Tune')] }), data()).songs).toHaveLength(2);
  });
  it('keeps the furthest progress of a task and one task per weak spot', () => {
    const m = merge(
      data({ tasks: [task('x', 'a', { target: '3 clean runs (2/3)' }), task('p', 'a', { rule: 'rushing', createdAt: at(1) }), task('q', 'a', { rule: 'hesitation' })] }),
      data({ tasks: [task('x', 'a'), task('p2', 'a', { rule: 'rushing', status: 'done', doneAt: at(8), createdAt: at(2) }), task('q2', 'a', { rule: 'hesitation', target: '3 clean runs (1/3)' })] }),
    );
    expect(m.tasks.find((t) => t.id === 'x')?.target).toBe('3 clean runs (2/3)');
    expect(m.tasks.map((t) => t.id).sort()).toEqual(['p2', 'q2', 'x']);
  });
  it('agrees on both sides for random libraries, and never loses a session', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 150; round++) {
      const lib = (side: string) => data({
        songs: Array.from({ length: rnd(5) }, () => { const own = rnd(2); const n = rnd(3); return song(own ? `${side}${n}` : `c${n}`, `T${rnd(2)}`, rnd(4), rnd(2) ? { updatedAt: at(rnd(9)), tempoBpm: 60 + rnd(3) } : {}); }).filter((s, i, xs) => xs.findIndex((y) => y.id === s.id) === i),
        sessions: Array.from({ length: rnd(4) }, (_, i) => session(`${rnd(2) ? side : 'c'}${i}`, `${side}${rnd(3)}`)),
        tasks: Array.from({ length: rnd(5) }, (_, i) => task(`${rnd(2) ? side : 'c'}${i}`, 'c0', { rule: `r${rnd(2)}`, target: `3 clean runs (${rnd(3)}/3)`, createdAt: at(rnd(5)), ...(rnd(2) ? { status: 'done' as const, doneAt: at(rnd(9)) } : {}) })),
        lessons: rnd(2) ? [lesson(`${side}${rnd(3)}`, rnd(5), rnd(100))] : [],
      });
      const [a, b] = [lib('a'), lib('b')];
      const m = merge(a, b);
      expect(new Set(m.sessions.map((s) => s.id))).toEqual(new Set([...a.sessions, ...b.sessions].map((s) => s.id)));
    }
  });
});

describe('validRecord', () => {
  it('accepts what the app stores and refuses broken records', () => {
    for (const [t, r] of [['songs', song('a')], ['sessions', session('s', 'a')], ['tasks', task('t', 'a')], ['lessons', lesson('a', 1)]] as const) expect(validRecord(t, r)).toBeTruthy();
    for (const [t, r] of [['songs', { ...song('a'), notes: 'x' }], ['songs', { ...song('a'), tempoBpm: 0 }], ['sessions', { id: 's' }], ['tasks', { ...task('t', 'a'), measures: [1] }], ['lessons', { songId: 'a' }], ['other', song('a')], ['songs', null]] as const) expect(validRecord(t, r)).toBeUndefined();
  });
});

/** Two devices joined by a pipe that passes messages on in order, a moment later, as text. */
function connect(dbA: PianoDb, dbB: PianoDb, cutAfter = Infinity) {
  const states: { a: SyncState; b: SyncState } = { a: { phase: 'idle' }, b: { phase: 'idle' } };
  let n = 0;
  let biggest = 0;
  const inFlight = { a: 0, b: 0 };
  let most = 0;
  const pipe = (to: () => SyncSession, dir: 'a' | 'b') => (m: SyncMessage) => {
    const text = JSON.stringify(m);
    biggest = Math.max(biggest, new TextEncoder().encode(text).length);
    most = Math.max(most, ++inFlight[dir]);
    if (++n === cutAfter) setTimeout(() => { a.dispose(); b.dispose(); });
    if (n >= cutAfter) return;
    setTimeout(() => { inFlight[dir]--; to().receive(JSON.parse(text)); });
  };
  const a: SyncSession = new SyncSession(pipe(() => b, 'a'), (s) => (states.a = s), dbA);
  const b: SyncSession = new SyncSession(pipe(() => a, 'b'), (s) => (states.b = s), dbB);
  const settled = async () => {
    for (let i = 0; i < 2000 && [states.a, states.b].some((s) => s.phase === 'running' || s.phase === 'idle'); i++) await new Promise((r) => setTimeout(r, 2));
  };
  return { a, b, states, settled, stats: () => ({ biggest, most, n }) };
}
const libs = async () => {
  const [pc, pad] = [new PianoDb(`pc-${Math.random()}`), new PianoDb(`pad-${Math.random()}`)];
  const builtIn = catalogEntryToSong(loadCatalogEntries()[0]);
  await pc.songs.bulkPut([builtIn, song('one', 'Größe 音楽', 1, { musicXml: '音"\\\n'.repeat(60_000) }), song('two', 'Two', 1)]);
  await pad.songs.bulkPut([builtIn, song('two-pad', 'Two', 3)]);
  await pc.sessions.bulkPut(Array.from({ length: 300 }, (_, i) => session(`pc${i}`, 'one')));
  await pad.sessions.bulkPut([session('pad1', 'two-pad'), session('pad2', builtIn.id)]);
  await pad.lessons.put(lesson('two-pad', 4));
  return { pc, pad, builtIn };
};

describe('SyncSession', () => {
  it('brings both devices to the same library in small messages', async () => {
    const { pc, pad } = await libs();
    const c = connect(pc, pad);
    c.a.start();
    await c.settled();
    expect(c.states.a).toMatchObject({ phase: 'done', here: { sessions: 2, lessons: 1 }, there: { songs: 2, sessions: 301 } });
    expect(c.states.b.phase).toBe('done');
    expect(canon(await readLibrary(pc))).toEqual(canon(await readLibrary(pad)));
    expect((await pad.songs.toArray()).map((s) => s.title).sort()).toEqual(expect.arrayContaining(['Größe 音楽', 'Two']));
    expect(await pad.songs.count()).toBe(3);
    expect(c.stats().biggest).toBeLessThan(16_000);
    expect(c.stats().most).toBeLessThan(25); // notes never wait behind the whole library
  });
  it('sends almost nothing the second time, also when both press Sync at once', async () => {
    const { pc, pad } = await libs();
    const first = connect(pc, pad);
    first.a.start();
    await first.settled();
    const c = connect(pc, pad);
    c.a.start();
    c.b.start();
    await c.settled();
    const none = { songs: 0, sessions: 0, tasks: 0, lessons: 0 };
    expect(c.states.a).toMatchObject({ phase: 'done', here: none, there: none });
    expect(c.states.b).toMatchObject({ phase: 'done', here: none, there: none });
    expect(c.stats().n).toBeLessThan(20);
  });
  it('changes nothing when the connection drops half way, and works again afterwards', async () => {
    const { pc, pad } = await libs();
    const before = [canon(await readLibrary(pc)), canon(await readLibrary(pad))];
    const cut = connect(pc, pad, 40);
    cut.a.start();
    await cut.settled();
    expect([cut.states.a.phase, cut.states.b.phase]).toEqual(['failed', 'failed']);
    expect([canon(await readLibrary(pc)), canon(await readLibrary(pad))]).toEqual(before);
    const c = connect(pc, pad);
    c.b.start();
    await c.settled();
    expect(c.states.b.phase).toBe('done');
    expect(canon(await readLibrary(pc))).toEqual(canon(await readLibrary(pad)));
  });
  it('carries an edited built-in song over', async () => {
    const { pc, pad, builtIn } = await libs();
    await updateSong(builtIn.id, { tempoBpm: 63 }, pad);
    const c = connect(pc, pad);
    c.a.start();
    await c.settled();
    expect((await pc.songs.get(builtIn.id))?.tempoBpm).toBe(63);
  });
});
