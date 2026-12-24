// Built-in catalog: entries live in ./catalog/*.ts (default export: CatalogEntry or CatalogEntry[]).
import { db as defaultDb, type PianoDb } from '../core/db';
import { songFromText } from '../core/music';
import { songToMusicXml } from '../core/musicxml';
import type { Song } from '../core/types';
import type { CatalogEntry } from './catalogTypes';

/** Catalog songs carry a fingerprint of the entry they were built from (extra field, stored by Dexie). */
export type CatalogSong = Song & { catalogHash?: string };

const modules = import.meta.glob<{ default?: CatalogEntry | CatalogEntry[] }>(['./catalog/*.ts', '!./catalog/*.test.ts'], { eager: true });

function isEntry(e: unknown): e is CatalogEntry {
  const x = e as CatalogEntry;
  return !!x && typeof x === 'object' && typeof x.id === 'string' && typeof x.title === 'string' &&
    typeof x.tempoBpm === 'number' && Array.isArray(x.timeSig) && (typeof x.right === 'string' || typeof x.left === 'string');
}

/** All valid catalog entries found in ./catalog, sorted by level then title. Invalid or duplicate entries are skipped. */
export function loadCatalogEntries(): CatalogEntry[] {
  const out = new Map<string, CatalogEntry>();
  for (const [path, mod] of Object.entries(modules)) {
    const d = mod.default;
    for (const e of Array.isArray(d) ? d : d ? [d] : []) {
      if (!isEntry(e)) { console.warn(`Catalog: skipping invalid entry in ${path}`); continue; }
      if (out.has(e.id)) { console.warn(`Catalog: duplicate id ${e.id} in ${path}`); continue; }
      out.set(e.id, e);
    }
  }
  return [...out.values()].sort((a, b) => a.level - b.level || a.title.localeCompare(b.title));
}

/** Small stable string hash (FNV-1a, hex). */
export function hashString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export const catalogEntryHash = (e: CatalogEntry) => hashString(JSON.stringify(e, Object.keys(e).sort()));

export function catalogEntryToSong(e: CatalogEntry): CatalogSong {
  const base = songFromText({ id: e.id, title: e.title, bpm: e.tempoBpm, timeSig: e.timeSig, right: e.right, left: e.left });
  const song: CatalogSong = {
    ...base,
    source: 'catalog',
    ...(e.composer ? { composer: e.composer } : {}),
    level: e.level,
    key: e.key,
    tags: [...e.tags],
    licence: e.licence,
    catalogHash: catalogEntryHash(e),
  };
  song.musicXml = songToMusicXml(song);
  return song;
}

/**
 * Upsert the catalog into the database. New entries are added; catalog songs whose entry changed are rebuilt
 * (keeping createdAt and the user's tags); unchanged ones and every non-catalog song are left alone.
 * Returns the ids that were added or refreshed.
 */
export async function seedCatalog(d: PianoDb = defaultDb, entries: CatalogEntry[] = loadCatalogEntries()): Promise<{ added: string[]; refreshed: string[] }> {
  const added: string[] = [];
  const refreshed: string[] = [];
  await d.transaction('rw', d.songs, async () => {
    const existing = new Map((await d.songs.bulkGet(entries.map((e) => e.id))).filter((s): s is Song => !!s).map((s) => [s.id, s as CatalogSong]));
    const puts: Song[] = [];
    for (const e of entries) {
      const old = existing.get(e.id);
      if (old && old.source !== 'catalog') continue; // never touch user songs
      const hash = catalogEntryHash(e);
      if (old && old.catalogHash === hash) continue;
      const song = catalogEntryToSong(e);
      song.createdAt = old?.createdAt ?? new Date().toISOString();
      if (old?.tagsUpdatedAt) Object.assign(song, { tags: old.tags, tagsUpdatedAt: old.tagsUpdatedAt });
      puts.push(song);
      (old ? refreshed : added).push(e.id);
    }
    if (puts.length) await d.songs.bulkPut(puts);
  });
  return { added, refreshed };
}
