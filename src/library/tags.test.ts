import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { PianoDb } from '../core/db';
import { songFromText } from '../core/music';
import type { Song } from '../core/types';
import { mergeLibraries, stableJson, type SyncData } from '../sync/merge';
import { readLibrary } from '../sync/records';
import { loadCatalogEntries, seedCatalog } from './catalog';
import { changeSongTags, updateSong } from './libraryStore';
import { allTags, cleanTags, parseTags } from './tags';

const song = (extra: Partial<Song>): Song => ({ ...songFromText({ id: 's', title: 'Song', right: 'C4:4' }), source: 'musicxml', createdAt: '2026-01-01', ...extra });
const lib = (...songs: Song[]): SyncData => ({ songs, sessions: [], tasks: [], lessons: [] });

describe('tags', () => {
  it('tidies what was typed and reuses known spellings', () => {
    expect(cleanTags([' #Slow   songs ', 'slow songs', '', '# '])).toEqual(['Slow songs']);
    expect(parseTags('christmas, new one,', ['Christmas'])).toEqual(['Christmas', 'new one']);
  });

  it('lists the own tags before the built-in ones', () => {
    expect(allTags([song({ tags: ['bach', 'zoo'] }), song({ tags: ['Zoo', 'mum'] })], ['bach'])).toEqual(['mum', 'zoo', 'bach']);
  });

  it('keeps the tags of a built-in song when the catalog changes, and lets it take part in a sync', async () => {
    const db = new PianoDb('tags-' + Math.random());
    const entry = loadCatalogEntries()[0];
    await seedCatalog(db, [entry]);
    expect((await readLibrary(db)).songs).toHaveLength(0);
    await changeSongTags(entry.id, () => ['mine'], db);
    expect((await readLibrary(db)).songs).toHaveLength(1);
    await seedCatalog(db, [{ ...entry, title: 'New title' }]);
    expect(await db.songs.get(entry.id)).toMatchObject({ title: 'New title', tags: ['mine'], tagsUpdatedAt: expect.any(String) });
  });

  it('keeps every one of several quick changes', async () => {
    const db = new PianoDb('tags-' + Math.random());
    await db.songs.put(song({ tags: ['one', 'two'] }));
    await Promise.all([
      changeSongTags('s', (t) => [...t, 'aaa'], db),
      changeSongTags('s', (t) => t.filter((x) => x !== 'one'), db),
      changeSongTags('s', (t) => [...t, 'bbb'], db),
    ]);
    expect((await db.songs.get('s'))?.tags).toEqual(['two', 'aaa', 'bbb']);
    await expect(changeSongTags('gone', (t) => t, db)).rejects.toThrow('Song not found.');
  });

  it('keeps an edit to a built-in song when a device that loaded the catalog later tagged it', async () => {
    const [pc, ipad] = [new PianoDb('tags-' + Math.random()), new PianoDb('tags-' + Math.random())];
    const entry = loadCatalogEntries()[0];
    await seedCatalog(pc, [entry]);
    await updateSong(entry.id, { title: 'My title', tempoBpm: 55 }, pc);
    await seedCatalog(ipad, [entry]);
    await ipad.songs.update(entry.id, { createdAt: '2999-01-01T00:00:00.000Z' });
    await changeSongTags(entry.id, () => ['mine'], ipad);
    const [a, b] = [await readLibrary(pc), await readLibrary(ipad)];
    const [one, two] = [mergeLibraries(a, b), mergeLibraries(b, a)];
    expect(one.songs[0]).toMatchObject({ title: 'My title', tempoBpm: 55, tags: ['mine'] });
    expect(stableJson(one.songs)).toBe(stableJson(two.songs));
  });

  it('syncs tags apart from other edits, the same on both devices', () => {
    const tagged = song({ tags: ['a'], tagsUpdatedAt: '2026-01-02' });
    const renamed = song({ title: 'Renamed', updatedAt: '2026-01-03' });
    const [one, two] = [mergeLibraries(lib(tagged), lib(renamed)), mergeLibraries(lib(renamed), lib(tagged))];
    expect(one.songs[0]).toMatchObject({ title: 'Renamed', tags: ['a'], tagsUpdatedAt: '2026-01-02' });
    expect(stableJson(one.songs)).toBe(stableJson(two.songs));
    // a removed tag stays removed
    const removed = { ...tagged, tags: [], tagsUpdatedAt: '2026-01-04' };
    expect(mergeLibraries(lib(one.songs[0]), lib(removed)).songs[0]).toMatchObject({ title: 'Renamed', tags: [] });
  });
});
