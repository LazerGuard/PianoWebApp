import { describe, expect, it } from 'vitest';
import type { DetectCandidate, TrackerResult } from '../../detect/tracker';
import { AUTO_OPEN_CONFIDENCE, shouldAutoOpen } from './autoOpen';

const r = (over: Partial<TrackerResult> = {}): TrackerResult => ({
  status: 'tracking', songId: 'a', hands: 'both', measure: 5, eventIndex: 1, beat: 1, confidence: 0.95, candidates: [], ...over,
});
const cand = (songId: string): DetectCandidate => ({ songId, hands: 'both', measure: 1, eventIndex: 0, beat: 0, score: 1 });
const on = { page: 'library' };

describe('shouldAutoOpen', () => {
  it('opens after two consecutive confident notes', () => {
    expect(shouldAutoOpen(r(), [r()], on)).toMatchObject({ songId: 'a', bar: 5 });
  });
  it('needs the threshold (>= 0.9)', () => {
    expect(AUTO_OPEN_CONFIDENCE).toBe(0.9);
    expect(shouldAutoOpen(r({ confidence: 0.9 }), [r({ confidence: 0.9 })], on)).toBeDefined();
    expect(shouldAutoOpen(r({ confidence: 0.89 }), [r()], on)).toBeUndefined();
  });
  it('ignores a one-note spike or a different song before', () => {
    expect(shouldAutoOpen(r(), [], on)).toBeUndefined();
    expect(shouldAutoOpen(r(), [r({ confidence: 0.5 })], on)).toBeUndefined();
    expect(shouldAutoOpen(r(), [r({ songId: 'b' })], on)).toBeUndefined();
  });
  it('refuses ambiguity between songs but allows repeats within the song', () => {
    expect(shouldAutoOpen(r({ ambiguousWith: [cand('b')] }), [r()], on)).toBeUndefined();
    expect(shouldAutoOpen(r({ ambiguousWith: [cand('a')] }), [r()], on)).toBeDefined();
  });
  it('respects the setting (undefined = on)', () => {
    expect(shouldAutoOpen(r(), [r()], { ...on, enabled: false })).toBeUndefined();
    expect(shouldAutoOpen(r(), [r()], { ...on, enabled: undefined })).toBeDefined();
  });
  it('only from library and progress pages', () => {
    expect(shouldAutoOpen(r(), [r()], { page: 'progress' })).toBeDefined();
    for (const page of ['settings', 'photo', 'practise']) expect(shouldAutoOpen(r(), [r()], { page })).toBeUndefined();
  });
  it('needs tracking status', () => {
    expect(shouldAutoOpen(r({ status: 'listening' }), [r()], on)).toBeUndefined();
  });
});
