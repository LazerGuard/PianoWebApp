// @vitest-environment jsdom
import { act, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { synthPerformance } from '../../core/testing/synth';
import type { PlayedNote } from '../../core/types';
import { fixtureSongs } from '../../detect/testing/songs';
import type { TrackerResult } from '../../detect/tracker';
import { DetectBanner } from './DetectBanner';
import { useAutoDetect, type NoteSubscribe } from './useAutoDetect';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const byId = new Map(fixtureSongs.map((s) => [s.id, s]));

describe('DetectBanner', () => {
  it('says Listening… without a confident result', () => {
    const html = renderToStaticMarkup(<DetectBanner result={{ status: 'listening', confidence: 0, candidates: [] }} songs={byId} onSelect={() => {}} />);
    expect(html).toContain('Listening…');
  });

  it('shows the song, bar, confidence and alternatives', () => {
    const result: TrackerResult = {
      status: 'tracking', songId: 'twinkle', hands: 'R', measure: 6, eventIndex: 20, beat: 22, confidence: 0.72,
      candidates: [{ songId: 'abc', hands: 'R', measure: 6, eventIndex: 18, beat: 22, score: 2 }],
      ambiguousWith: [{ songId: 'twinkle', hands: 'R', measure: 8, eventIndex: 27, beat: 30, score: 3 }],
    };
    const html = renderToStaticMarkup(<DetectBanner result={result} songs={Object.fromEntries(byId)} onSelect={() => {}} />);
    expect(html).toContain('Twinkle Twinkle');
    expect(html).toContain('bar 6');
    expect(html).toContain('72%');
    expect(html).toContain('bar 8'); // the repeat
    expect(html).toContain('Alphabet Song, bar 6');
    expect(html).toContain('Practise this');
  });
});

describe('useAutoDetect', () => {
  it('detects from subscribed notes and calls onSelect from the banner', () => {
    const listeners = new Set<(n: PlayedNote) => void>();
    const subscribe: NoteSubscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
    const onSelect = vi.fn();
    function Harness() {
      const songs = useMemo(() => fixtureSongs, []);
      const { result } = useAutoDetect(songs, subscribe);
      return <DetectBanner result={result} songs={(id) => byId.get(id)} onSelect={onSelect} />;
    }
    const el = document.createElement('div');
    const root = createRoot(el);
    act(() => root.render(<Harness />));
    expect(el.textContent).toContain('Listening');
    const notes = synthPerformance(byId.get('jingle')!, { hands: 'R', fromMeasure: 5, toMeasure: 6 });
    act(() => { for (const n of notes) for (const l of listeners) l(n); });
    expect(el.textContent).toContain('Playing: Jingle Bells, bar 6');
    act(() => [...el.querySelectorAll('button')].find((b) => b.textContent === 'Practise this')!.click());
    expect(onSelect).toHaveBeenCalledWith('jingle', 6);
    act(() => root.unmount());
    expect(listeners.size).toBe(0);
  });
});
