// App-level data helpers: live song list, catalog seeding, last song, note stream for auto-detect.
import { liveQuery } from 'dexie';
import { useEffect, useMemo, useState } from 'react';
import type { PlayedNote, Song } from '../../core/types';
import { listSongs, seedCatalog } from '../../library/libraryStore';
import { getMidi } from '../../midi/midiInput';
import type { NoteSubscribe } from '../detect';

let seeding: Promise<unknown> | undefined;
/** Seed the built-in catalog once per page load (idempotent; also refreshes changed entries). */
export function ensureCatalog(): Promise<unknown> {
  seeding ??= seedCatalog().catch((e) => console.error('Could not seed the catalog', e));
  return seeding;
}

const sameSong = (a: Song, b: Song) =>
  a.updatedAt === b.updatedAt && a.createdAt === b.createdAt && a.title === b.title && a.tempoBpm === b.tempoBpm && a.level === b.level &&
  a.musicXml === b.musicXml && a.notes.length === b.notes.length;
export function keepUnchanged(prev: Song[] | null, next: Song[]): Song[] {
  const old = new Map((prev ?? []).map((s) => [s.id, s]));
  return next.map((s) => {
    const o = old.get(s.id);
    return o && sameSong(o, s) ? o : s;
  });
}

/** All songs, kept up to date with IndexedDB. `null` while loading. */
export function useSongs(): Song[] | null {
  const [songs, setSongs] = useState<Song[] | null>(null);
  useEffect(() => {
    let sub: { unsubscribe(): void } | undefined;
    let cancelled = false;
    void ensureCatalog().then(() => {
      if (cancelled) return;
      sub = liveQuery(() => listSongs()).subscribe({
        // unchanged songs stay the same objects: a new object would restart the practice screen in mid-piece
        next: (s) => setSongs((prev) => keepUnchanged(prev, s)),
        error: (e) => {
          console.error('Could not read the library', e);
          setSongs([]);
        },
      });
    });
    return () => {
      cancelled = true;
      sub?.unsubscribe();
    };
  }, []);
  return songs;
}

export function useSongMap(songs: Song[] | null): Map<string, Song> {
  return useMemo(() => new Map((songs ?? []).map((s) => [s.id, s])), [songs]);
}

const LAST_SONG_KEY = 'piano-practice-last-song';
export const loadLastSongId = (): string | undefined => localStorage.getItem(LAST_SONG_KEY) ?? undefined;
export const saveLastSongId = (id: string) => localStorage.setItem(LAST_SONG_KEY, id);

const WELCOME_KEY = 'piano-practice-welcome-dismissed';
export const welcomeDismissed = () => localStorage.getItem(WELCOME_KEY) === '1';
export const dismissWelcome = () => localStorage.setItem(WELCOME_KEY, '1');

/** Played notes (note-ons) from the app-wide input stream: MIDI and the computer keyboard. Stable reference. */
export const subscribeNotes: NoteSubscribe = (fn: (n: PlayedNote) => void) =>
  getMidi().subscribe((e) => {
    if (e.type === 'noteon') fn(e.note);
  });
