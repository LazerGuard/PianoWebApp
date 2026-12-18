// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { Midi } from '@tonejs/midi';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { PianoDb } from '../core/db';
import { songFromText } from '../core/music';
import type { Session } from '../core/types';
import { catalogEntryHash, catalogEntryToSong, loadCatalogEntries, seedCatalog, type CatalogSong } from './catalog';
import type { CatalogEntry } from './catalogTypes';
import fixture from './fixtures/little-study.musicxml?raw';
import {
  deleteSong, exportLibrary, getSong, importFile, importFiles, importLibrary, listSongs, renameSong, saveSong,
  sessionAccuracy, songStats, updateSong,
} from './libraryStore';

const newDb = () => new PianoDb('test-' + Math.random());
const file = (parts: BlobPart[], name: string) => new File(parts, name);

function session(id: string, songId: string, startedAt: string, results: string[]): Session {
  return {
    id, songId, startedAt, played: [], settings: { mode: 'wait', hands: 'both', tempoPct: 100 },
    matches: results.map((r) => ({ result: r as Session['matches'][number]['result'] })),
  };
}

describe('library store CRUD', () => {
  it('saves, lists, renames, updates and deletes songs (with their history)', async () => {
    const d = newDb();
    await saveSong({ ...songFromText({ id: 'b', title: 'Beta' }), source: 'musicxml' }, d);
    const a = await saveSong({ ...songFromText({ id: 'a', title: 'Alpha', right: 'C4:1' }), source: 'midi' }, d);
    expect(a.createdAt).toBeTruthy();
    expect((await listSongs(d)).map((s) => s.title)).toEqual(['Alpha', 'Beta']);
    await renameSong('a', '  Aardvark ', d);
    expect((await getSong('a', d))?.title).toBe('Aardvark');
    const u = await updateSong('a', { tempoBpm: 72.4, level: 3 }, d);
    expect([u.tempoBpm, u.level]).toEqual([72, 3]);
    await expect(updateSong('a', { level: 9 }, d)).rejects.toThrow(/Level/);
    await expect(updateSong('a', { title: ' ' }, d)).rejects.toThrow(/empty/);
    await expect(updateSong('zzz', { level: 1 }, d)).rejects.toThrow(/not found/);

    await d.sessions.put(session('s1', 'a', '2026-01-01T00:00:00Z', ['correct']));
    await d.tasks.put({ id: 't1', songId: 'a', measures: [1, 1], hands: 'R', tempoPct: 60, mode: 'wait', reason: '', rule: 'x', status: 'open', createdAt: '' });
    await d.sessions.put(session('s2', 'b', '2026-01-01T00:00:00Z', ['correct']));
    await deleteSong('a', d);
    expect(await getSong('a', d)).toBeUndefined();
    expect(await d.sessions.count()).toBe(1);
    expect(await d.tasks.count()).toBe(0);
  });
});

describe('importFile', () => {
  it('imports .musicxml, .xml and .mxl', async () => {
    const d = newDb();
    const s1 = await importFile(file([fixture], 'study.musicxml'), d);
    expect(s1).toMatchObject({ title: 'Little Study in G', source: 'musicxml' });
    expect(s1.notes).toHaveLength(37);
    const zip = new JSZip();
    zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="a.xml"/></rootfiles></container>');
    zip.file('a.xml', fixture);
    const s2 = await importFile(file([await zip.generateAsync({ type: 'arraybuffer' })], 'study.mxl'), d);
    expect(s2.notes).toHaveLength(37);
    expect(s2.id).not.toBe(s1.id);
    expect(await d.songs.count()).toBe(2);
  });

  it('imports MIDI', async () => {
    const m = new Midi();
    m.addTrack().addNote({ midi: 64, ticks: 0, durationTicks: 480 });
    const d = newDb();
    const s = await importFile(file([m.toArray() as BlobPart], 'tune.mid'), d);
    expect(s).toMatchObject({ source: 'midi', title: 'tune' });
    expect(await getSong(s.id, d)).toBeTruthy();
  });

  it('names untitled MusicXML after the file and reports clear errors', async () => {
    const d = newDb();
    const bare = '<score-partwise><part-list/><part id="P1"><measure><attributes><divisions>1</divisions></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>';
    const res = await importFiles([
      file([bare], 'My Piece.xml'),
      file(['hello'], 'notes.txt'),
      file([], 'empty.mid'),
      file(['<score-partwise><part-list/><part id="P1"><measure/></part></score-partwise>'], 'silent.musicxml'),
      file(['garbage'], 'bad.mxl'),
    ], d);
    expect(res[0].song?.title).toBe('My Piece');
    expect(res[1].error).toMatch(/Unsupported file type/);
    expect(res[2].error).toMatch(/empty/);
    expect(res[3].error).toMatch(/No notes/);
    expect(res[4].error).toMatch(/not a valid/);
    expect(await d.songs.count()).toBe(1);
  });
});

describe('backup', () => {
  it('exports and re-imports the whole library', async () => {
    const d = newDb();
    await saveSong(songFromText({ id: 'x', right: 'C4:1' }), d);
    await d.sessions.put(session('s1', 'x', '2026-02-01T00:00:00Z', ['correct', 'missed']));
    const data = await exportLibrary(d);
    const d2 = newDb();
    const counts = await importLibrary(JSON.stringify(data), d2);
    expect(counts).toEqual({ songs: 1, sessions: 1, tasks: 0 });
    expect((await getSong('x', d2))?.notes).toHaveLength(1);
    const counts2 = await importLibrary(new Blob([JSON.stringify(data)]), d2);
    expect(counts2.songs).toBe(1);
    await expect(importLibrary('{', d2)).rejects.toThrow(/not valid JSON/);
    await expect(importLibrary('{"version":2}', d2)).rejects.toThrow(/not a piano library backup/);
  });
});

describe('songStats', () => {
  it('computes best accuracy and last practised date', async () => {
    expect(sessionAccuracy(session('q', 'a', '', ['correct', 'early', 'late', 'wrong', 'missed', 'extra', 'extra']))).toBeCloseTo(3 / 5);
    expect(sessionAccuracy(session('q', 'a', '', ['extra']))).toBeUndefined();
    const d = newDb();
    await d.sessions.bulkPut([
      session('1', 'a', '2026-03-01T10:00:00Z', ['correct', 'missed']),
      { ...session('2', 'a', '2026-03-05T10:00:00Z', ['correct', 'late', 'extra']), endedAt: '2026-03-05T10:05:00Z' },
      session('3', 'a', '2026-03-03T10:00:00Z', ['wrong']),
      session('4', 'b', '2026-03-02T10:00:00Z', []),
    ]);
    const st = await songStats(d);
    expect(st.a).toEqual({ bestAccuracy: 1, lastPractised: '2026-03-05T10:05:00Z', sessionCount: 3 });
    expect(st.b).toEqual({ lastPractised: '2026-03-02T10:00:00Z', sessionCount: 1 });
  });
});

describe('catalog', () => {
  const entry: CatalogEntry = {
    id: 'cat-test', title: 'Test tune', composer: 'Trad.', level: 2, key: 'G major', tags: ['folk'], tempoBpm: 90,
    timeSig: [3, 4], right: 'G4:1 A4:1 B4:1 | F#4:3', left: 'G2:3 | D3:3', licence: 'Public domain',
  };

  it('finds the sample entry via import.meta.glob', () => {
    const entries = loadCatalogEntries();
    expect(entries.some((e) => e.id === 'c-major-scale-right-hand')).toBe(true);
  });

  it('converts an entry to a song', () => {
    const s = catalogEntryToSong(entry);
    expect(s).toMatchObject({ id: 'cat-test', title: 'Test tune', composer: 'Trad.', source: 'catalog', level: 2, key: 'G major', tags: ['folk'], licence: 'Public domain', tempoBpm: 90, timeSig: [3, 4] });
    expect(s.notes).toHaveLength(6);
    expect(s.measures).toHaveLength(2);
    expect(s.musicXml).toContain('<fifths>1</fifths>');
    expect(s.musicXml).toContain('<step>F</step><alter>1</alter>');
  });

  it('seeds, refreshes changed entries, and never touches user songs', async () => {
    const d = newDb();
    await saveSong({ ...songFromText({ id: 'user-1', title: 'Mine' }), source: 'midi' }, d);
    const clash: CatalogEntry = { ...entry, id: 'user-1' };
    expect(await seedCatalog(d, [entry, clash])).toEqual({ added: ['cat-test'], refreshed: [] });
    expect((await getSong('user-1', d))?.title).toBe('Mine');
    const created = (await getSong('cat-test', d))!.createdAt;

    expect(await seedCatalog(d, [entry])).toEqual({ added: [], refreshed: [] });
    await updateSong('cat-test', { level: 5 }, d); // user tweak survives while the entry is unchanged
    expect(await seedCatalog(d, [entry])).toEqual({ added: [], refreshed: [] });
    expect((await getSong('cat-test', d))?.level).toBe(5);

    const changed = { ...entry, right: 'G4:3 | G4:3' };
    expect(await seedCatalog(d, [changed])).toEqual({ added: [], refreshed: ['cat-test'] });
    const s = (await getSong('cat-test', d)) as CatalogSong;
    expect(s.notes.filter((n) => n.hand === 'R')).toHaveLength(2);
    expect(s.catalogHash).toBe(catalogEntryHash(changed));
    expect(s.createdAt).toBe(created);
  });

  it('seeds the real catalog into an empty database', async () => {
    const d = newDb();
    const r = await seedCatalog(d);
    expect(r.added).toContain('c-major-scale-right-hand');
    const s = await getSong('c-major-scale-right-hand', d);
    expect(s?.notes.length).toBeGreaterThan(7);
  });
});
