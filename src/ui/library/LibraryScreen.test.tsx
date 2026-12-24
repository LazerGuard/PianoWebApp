// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { PianoDb } from '../../core/db';
import { songFromText } from '../../core/music';
import type { Song } from '../../core/types';
import { formatLastPractised } from './format';
import { LibraryScreen } from './LibraryScreen';

// Seed a single known entry so the test doesn't depend on the full starter catalog.
vi.mock('../../library/catalog', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../library/catalog')>();
  const sample = {
    id: 'cat-c-major-scale-rh', title: 'C major scale (right hand)', level: 1 as const, key: 'C major', tags: ['scale'],
    tempoBpm: 80, timeSig: [4, 4] as [number, number], licence: 'Public domain',
    right: 'C4:1 D4:1 E4:1 F4:1 | G4:1 A4:1 B4:1 C5:1 | B4:1 A4:1 G4:1 F4:1 | E4:1 D4:1 C4:2',
  };
  return { ...orig, seedCatalog: (d?: Parameters<typeof orig.seedCatalog>[0]) => orig.seedCatalog(d, [sample]) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function waitFor(check: () => boolean, ms = 2000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timeout');
    await act(() => new Promise((r) => setTimeout(r, 10)));
  }
}

const byText = (root: HTMLElement, sel: string, text: string) =>
  Array.from(root.querySelectorAll<HTMLElement>(sel)).find((e) => e.textContent?.trim() === text);

describe('LibraryScreen', () => {
  it('shows the catalog, filters, practises, edits and deletes with an in-UI confirm', async () => {
    const db = new PianoDb('test-' + Math.random());
    const el = document.createElement('div');
    document.body.appendChild(el);
    const onPractise = vi.fn<(s: Song) => void>();
    const onAddFromPhoto = vi.fn();
    const root = createRoot(el);
    await act(async () => root.render(<LibraryScreen onPractise={onPractise} onAddFromPhoto={onAddFromPhoto} db={db} />));
    await waitFor(() => !!el.querySelector('.lib-card'));
    expect(el.textContent).toContain('C major scale (right hand)');
    expect(el.textContent).toContain('Not practised yet');

    await act(async () => byText(el, 'button', 'Practise')!.click());
    expect(onPractise).toHaveBeenCalledWith(expect.objectContaining({ id: 'cat-c-major-scale-rh' }));
    await act(async () => byText(el, 'button', 'Add from photo')!.click());
    expect(onAddFromPhoto).toHaveBeenCalled();

    await act(async () => byText(el, 'button', 'Level 5')!.click());
    expect(el.querySelector('.lib-card')).toBeNull();
    expect(el.textContent).toContain('No songs match');
    await act(async () => byText(el, 'button', 'All levels')!.click());

    // Edit tempo
    await act(async () => byText(el, 'button', 'Edit')!.click());
    const tempo = el.querySelector<HTMLInputElement>('.lib-edit input[type=number]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(tempo, '66');
      tempo.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => byText(el, 'button', 'Save')!.click());
    await waitFor(() => el.textContent!.includes('♩ = 66'));
    expect((await db.songs.get('cat-c-major-scale-rh'))?.tempoBpm).toBe(66);

    // Delete with confirmation
    await act(async () => byText(el, 'button', 'Delete')!.click());
    expect(el.querySelector('[role=alertdialog]')).not.toBeNull();
    await act(async () => byText(el.querySelector('[role=alertdialog]')!, 'button', 'Delete')!.click());
    await waitFor(() => !el.querySelector('.lib-card'));
    expect(await db.songs.count()).toBe(0);

    // Import an unsupported file -> clear error
    const input = el.querySelector<HTMLInputElement>('[data-testid=import-input]')!;
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'photo.png')], configurable: true });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    await waitFor(() => !!el.querySelector('.lib-msg--error'));
    expect(el.querySelector('.lib-msg--error')!.textContent).toMatch(/photo\.png: Unsupported file type/);
    await act(async () => root.unmount());
  });

  it('adds, filters by and removes tags', async () => {
    const db = new PianoDb('test-' + Math.random());
    const other = songFromText({ id: 'other', title: 'Other song', right: 'C4:4' });
    await db.songs.put({ ...other, source: 'musicxml', tags: ['Movies'] });
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => root.render(<LibraryScreen onPractise={() => {}} db={db} />));
    await waitFor(() => el.querySelectorAll('.lib-card').length === 2);
    const card = () => Array.from(el.querySelectorAll<HTMLElement>('.lib-card')).find((c) => c.textContent!.includes('C major scale'))!;

    await act(async () => byText(card(), 'button', 'Edit tags')!.click());
    const input = card().querySelector<HTMLInputElement>('.lib-tag-entry input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'movies, #For  Mum');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => byText(card(), 'button', 'Done')!.click());
    await waitFor(() => !!byText(card(), 'button', 'For Mum'));
    const saved = await db.songs.get('cat-c-major-scale-rh');
    expect(saved).toMatchObject({ tags: ['scale', 'Movies', 'For Mum'], tagsUpdatedAt: expect.any(String) });
    expect(saved?.updatedAt).toBeUndefined();

    await act(async () => byText(el.querySelector('.lib-tagbar')!, 'button', 'For Mum')!.click());
    expect(el.querySelectorAll('.lib-card')).toHaveLength(1);
    // The tag goes off its last song: the filter goes with it.
    await act(async () => byText(card(), 'button', 'Edit tags')!.click());
    await act(async () => card().querySelector<HTMLElement>('[aria-label="Remove tag For Mum"]')!.click());
    await waitFor(() => el.querySelectorAll('.lib-card').length === 2);
    expect((await db.songs.get('cat-c-major-scale-rh'))?.tags).toEqual(['scale', 'Movies']);
    await act(async () => root.unmount());
  });

  it('hides the sheet music, keeps the play button and remembers it', async () => {
    const db = new PianoDb('test-' + Math.random());
    const el = document.createElement('div');
    document.body.appendChild(el);
    const open = async () => {
      const root = createRoot(el);
      await act(async () => root.render(<LibraryScreen onPractise={() => {}} db={db} />));
      await waitFor(() => !!el.querySelector('.lib-card'));
      return root;
    };
    let root = await open();
    expect(el.querySelectorAll('.lib-strip')).toHaveLength(1);
    await act(async () => el.querySelector<HTMLInputElement>('.lib-check input')!.click());
    expect(el.querySelectorAll('.lib-strip')).toHaveLength(0);
    expect(el.querySelectorAll('.lib-play')).toHaveLength(1);
    await act(async () => root.unmount());
    root = await open();
    expect(el.querySelectorAll('.lib-strip')).toHaveLength(0);
    await act(async () => root.unmount());
    localStorage.clear();
  });

  it('formats last practised dates', () => {
    const now = new Date('2026-05-10T12:00:00');
    expect(formatLastPractised(undefined, now)).toBe('Not practised yet');
    expect(formatLastPractised(new Date('2026-05-10T08:00:00').toISOString(), now)).toBe('Practised today');
    expect(formatLastPractised(new Date('2026-05-09T08:00:00').toISOString(), now)).toBe('Practised yesterday');
    expect(formatLastPractised(new Date('2026-05-06T08:00:00').toISOString(), now)).toBe('Practised 4 days ago');
  });
});
