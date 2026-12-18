import type { MatchRecord, PlayedNote, SessionSettings, Song } from '../core/types';
import type { MatcherOptions, MatcherResults, MatcherState } from './matcher';

export type MatcherRequest =
  | { type: 'init'; song: Song; settings: SessionSettings; options?: MatcherOptions }
  | { type: 'start'; atMs: number }
  | { type: 'note'; note: PlayedNote }
  | { type: 'tick'; nowMs: number }
  | { type: 'results'; reqId: number };

export type MatcherResponse =
  | { type: 'update'; records: MatchRecord[]; state: MatcherState }
  | { type: 'results'; reqId: number; results: MatcherResults }
  | { type: 'error'; message: string };
