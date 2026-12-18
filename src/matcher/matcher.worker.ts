// Runs the matcher off the main thread. See client.ts for the main-thread side.
import { createMatcher, type Matcher } from './matcher';
import type { MatcherRequest, MatcherResponse } from './protocol';

let m: Matcher | undefined;
const post = (msg: MatcherResponse) => (self as unknown as { postMessage(m: MatcherResponse): void }).postMessage(msg);

self.onmessage = (ev: MessageEvent<MatcherRequest>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') {
      m = createMatcher(msg.song, msg.settings, msg.options);
      return;
    }
    if (!m) throw new Error('matcher not initialised');
    switch (msg.type) {
      case 'start':
        m.start(msg.atMs);
        post({ type: 'update', records: [], state: m.state });
        break;
      case 'note':
        post({ type: 'update', records: m.onNote(msg.note), state: m.state });
        break;
      case 'tick':
        post({ type: 'update', records: m.tick(msg.nowMs), state: m.state });
        break;
      case 'results':
        post({ type: 'results', reqId: msg.reqId, results: m.results });
        break;
    }
  } catch (err) {
    post({ type: 'error', message: (err as Error)?.message ?? String(err) });
  }
};
