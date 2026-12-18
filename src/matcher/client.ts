// Matcher client: runs the matcher in a Web Worker when possible, otherwise on the main thread.
// Both paths have the same async-update interface.
import type { MatchRecord, PlayedNote, SessionSettings, Song } from '../core/types';
import { createMatcher, type MatcherOptions, type MatcherResults, type MatcherState } from './matcher';
import type { MatcherRequest, MatcherResponse } from './protocol';

export type MatcherUpdate = (records: MatchRecord[], state: MatcherState) => void;

export type MatcherClient = {
  readonly kind: 'worker' | 'main';
  start(atMs: number): void;
  note(n: PlayedNote): void;
  tick(nowMs: number): void;
  getResults(): Promise<MatcherResults>;
  dispose(): void;
};

/** Synchronous main-thread fallback (also handy in tests). */
export function createMainThreadMatcherClient(song: Song, settings: SessionSettings, options: MatcherOptions | undefined, onUpdate: MatcherUpdate): MatcherClient {
  const m = createMatcher(song, settings, options);
  return {
    kind: 'main',
    start: (at) => {
      m.start(at);
      onUpdate([], m.state);
    },
    note: (n) => onUpdate(m.onNote(n), m.state),
    tick: (now) => onUpdate(m.tick(now), m.state),
    getResults: async () => m.results,
    dispose: () => undefined,
  };
}

export function createWorkerMatcherClient(song: Song, settings: SessionSettings, options: MatcherOptions | undefined, onUpdate: MatcherUpdate): MatcherClient {
  const worker = new Worker(new URL('./matcher.worker.ts', import.meta.url), { type: 'module' });
  let reqId = 0;
  const waiting = new Map<number, (r: MatcherResults) => void>();
  worker.onmessage = (ev: MessageEvent<MatcherResponse>) => {
    const msg = ev.data;
    if (msg.type === 'update') onUpdate(msg.records, msg.state);
    else if (msg.type === 'results') {
      waiting.get(msg.reqId)?.(msg.results);
      waiting.delete(msg.reqId);
    } else console.error('matcher worker:', msg.message);
  };
  const send = (m: MatcherRequest) => worker.postMessage(m);
  send({ type: 'init', song, settings, options });
  return {
    kind: 'worker',
    start: (atMs) => send({ type: 'start', atMs }),
    note: (note) => send({ type: 'note', note }),
    tick: (nowMs) => send({ type: 'tick', nowMs }),
    getResults: () =>
      new Promise((resolve) => {
        const id = ++reqId;
        waiting.set(id, resolve);
        send({ type: 'results', reqId: id });
      }),
    dispose: () => worker.terminate(),
  };
}

/** Worker if available, otherwise the main-thread fallback. */
export function createMatcherClient(
  song: Song,
  settings: SessionSettings,
  options: MatcherOptions | undefined,
  onUpdate: MatcherUpdate,
  prefer: 'worker' | 'main' = 'worker',
): MatcherClient {
  if (prefer === 'worker' && typeof Worker !== 'undefined') {
    try {
      return createWorkerMatcherClient(song, settings, options, onUpdate);
    } catch (err) {
      console.warn('Matcher worker unavailable, using main thread', err);
    }
  }
  return createMainThreadMatcherClient(song, settings, options, onUpdate);
}
