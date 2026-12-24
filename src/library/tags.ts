// The user's own tags on songs.
import type { Song } from '../core/types';

export const MAX_TAG_LENGTH = 30;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** "#  Slow  songs" -> "Slow songs" */
export const cleanTag = (t: string): string => t.replace(/\s+/g, ' ').trim().replace(/^#\s*/, '').slice(0, MAX_TAG_LENGTH).trim();

/** Tidy a list of tags: no empty ones and none twice, whatever their capitals. */
export function cleanTags(tags: string[]): string[] {
  const out: string[] = [];
  for (const t of tags.map(cleanTag)) if (t && !out.some((o) => same(o, t))) out.push(t);
  return out;
}

export const hasTag = (s: Song, tag: string): boolean => !!s.tags?.some((t) => same(t, tag));

/** Tags as typed (several with commas), spelled the way `known` tags already are. */
export function parseTags(text: string, known: string[]): string[] {
  return cleanTags(text.split(',')).map((t) => known.find((k) => same(k, t)) ?? t);
}

/** Every tag in the library: the user's own first, then the ones that came with the built-in songs, each by name. */
export function allTags(songs: Song[], builtIn: string[]): string[] {
  const names = new Map<string, string>();
  for (const s of songs) for (const t of s.tags ?? []) if (!names.has(t.toLowerCase())) names.set(t.toLowerCase(), t);
  const own = (t: string) => !builtIn.some((b) => same(b, t));
  return [...names.values()].sort((a, b) => Number(own(b)) - Number(own(a)) || a.localeCompare(b));
}
