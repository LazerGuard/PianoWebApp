// One sync over a link. Both sides do the same thing: send an index of the library, send the records the other
// side lacks, and merge once everything has arrived. Texts are cut into small pieces and only a few are on their
// way at any time, so notes played meanwhile are not held up behind them.
import type { PianoDb } from '../core/db';
import { applyLibrary, indexOf, missingFrom, readLibrary, rebuild, validIndex, validRecord, type AnyRecord, type Counts, type SyncIndex, type Table } from './records';
import type { SyncData } from './merge';

export type SyncMessage =
  | { t: 'sync'; k: 'part'; seq: number; doc: Doc; last: boolean; d: string }
  | { t: 'sync'; k: 'ack'; seq: number }
  | { t: 'sync'; k: 'done'; counts: Counts }
  | { t: 'sync'; k: 'stop'; why: string };
type Doc = 'index' | 'records' | 'end';

export type SyncState =
  | { phase: 'idle' }
  | { phase: 'running'; done: number; total?: number }
  | { phase: 'done'; here: Counts; there: Counts; aliases: ReadonlyMap<string, string> }
  | { phase: 'failed'; message: string };

/** PeerJS refuses JSON messages over about 16 KB; a character takes up to 3 bytes. */
const PART_CHARS = 5000;
const WINDOW = 8;
/** Records are sent in batches of about this size. */
const BATCH_CHARS = 200_000;
const MAX_DOC_CHARS = 40_000_000;
const ANSWER_MS = 10_000;
const MERGE_MS = 60_000;

const NO_ANSWER = 'The other device did not answer. Reload the site there, so that both have the latest version, and try again.';
const STOPPED = 'The connection was interrupted. Nothing was changed on this device; try again.';

type Run = {
  data: SyncData;
  index: SyncIndex;
  theirs?: SyncIndex;
  received: [Table, AnyRecord][];
  rejected: number;
  expected: number;
  ended: boolean; // the other side has sent everything
  sent: boolean; // and so have we
  applied?: { counts: Counts; aliases: Map<string, string> };
  applying: boolean;
  there?: Counts;
  heard: boolean;
};

export class SyncSession {
  private run?: Run;
  private epoch = 0;
  private queue: SyncMessage[] = [];
  private nextSeq = 0;
  private acked = 0;
  private sentSeq = 0;
  private inSeq = 0;
  private inDoc = '';
  private ready = false; // the library has been read; parts that come earlier wait in `early`
  private early: Extract<SyncMessage, { k: 'part' }>[] = [];
  private drained?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly send: (m: SyncMessage) => void;
  private readonly onState: (s: SyncState) => void;
  private readonly db?: PianoDb;

  constructor(send: (m: SyncMessage) => void, onState: (s: SyncState) => void, db?: PianoDb) {
    this.send = send;
    this.onState = onState;
    this.db = db;
  }

  get running() {
    return this.run !== undefined;
  }

  /** The user pressed Sync here. */
  start() {
    if (!this.run) void this.begin();
  }

  /** The connection is gone. */
  dispose() {
    if (this.run) this.fail(this.run.applied ? 'The connection was interrupted before the other device had finished. Sync again to be sure.' : STOPPED, false);
  }

  /** True when the message belonged to a sync. */
  receive(x: unknown): boolean {
    if (typeof x !== 'object' || x === null || (x as { t?: unknown }).t !== 'sync') return false;
    const m = x as SyncMessage;
    if (m.k === 'part') {
      if (!this.run) {
        // The other side starts. Anything else is left over from a sync that was stopped.
        if (m.doc !== 'index' || m.seq !== 0) return true;
        void this.begin(m);
        return true;
      }
      this.part(m);
    } else if (this.run && m.k === 'ack') {
      if (m.seq + 1 > this.acked && m.seq < this.sentSeq) this.acked = m.seq + 1;
      this.touch();
      this.pump();
    } else if (this.run && m.k === 'done') {
      this.run.there = m.counts;
      this.finishIfComplete();
    } else if (this.run && m.k === 'stop') {
      this.fail('The sync failed on the other device. Nothing was lost; try again.', false);
    }
    return true;
  }

  private async begin(first?: Extract<SyncMessage, { k: 'part' }>) {
    const epoch = ++this.epoch;
    this.queue = [];
    this.nextSeq = this.acked = this.sentSeq = this.inSeq = 0;
    this.inDoc = '';
    this.early = first ? [first] : [];
    const run: Run = {
      data: { songs: [], sessions: [], tasks: [], lessons: [] },
      index: { songs: {}, sessions: {}, tasks: {}, lessons: {} },
      received: [], rejected: 0, expected: 0, ended: false, sent: false, applying: false, heard: false,
    };
    this.run = run;
    this.ready = false;
    this.onState({ phase: 'running', done: 0 });
    this.touch();
    try {
      run.data = await readLibrary(this.db);
      if (this.epoch !== epoch || this.run !== run) return;
      run.index = indexOf(run.data);
      this.ready = true;
      this.sendDoc('index', JSON.stringify(run.index));
      for (const m of this.early.splice(0)) this.part(m);
    } catch (e) {
      if (this.run === run) this.fail(`Could not read the library: ${(e as Error).message}`);
    }
  }

  private touch() {
    clearTimeout(this.timer);
    const ms = this.run?.applying ? MERGE_MS : ANSWER_MS;
    this.timer = setTimeout(() => this.fail(this.run?.heard ? STOPPED : NO_ANSWER), ms);
  }

  private fail(message: string, tell = true) {
    if (!this.run) return;
    this.end();
    if (tell) this.send({ t: 'sync', k: 'stop', why: message });
    this.onState({ phase: 'failed', message });
  }

  private end() {
    clearTimeout(this.timer);
    this.run = undefined;
    this.epoch++;
    this.queue = [];
    this.early = [];
    this.inDoc = '';
    this.drained?.();
    this.drained = undefined;
  }

  // ---- sending

  private sendDoc(doc: Doc, text: string) {
    for (let i = 0; i === 0 || i < text.length; i += PART_CHARS) {
      this.queue.push({ t: 'sync', k: 'part', seq: this.nextSeq++, doc, last: i + PART_CHARS >= text.length, d: text.slice(i, i + PART_CHARS) });
    }
    this.pump();
  }

  private pump() {
    while (this.queue.length && this.sentSeq - this.acked < WINDOW) {
      this.sentSeq++;
      this.send(this.queue.shift()!);
    }
    if (!this.queue.length && this.drained) {
      const go = this.drained;
      this.drained = undefined;
      go();
    }
  }

  private async sendRecords(run: Run, records: [Table, AnyRecord][]) {
    let batch: string[] = [];
    let size = 0;
    const flush = async () => {
      if (batch.length) this.sendDoc('records', `[${batch.join(',')}]`);
      batch = [];
      size = 0;
      // wait until this batch is on its way before making the next one
      if (this.queue.length) await new Promise<void>((r) => (this.drained = r));
    };
    for (const r of records) {
      const text = JSON.stringify(r);
      batch.push(text);
      size += text.length;
      if (size < BATCH_CHARS) continue;
      await flush();
      if (this.run !== run) return;
    }
    await flush();
    if (this.run !== run) return;
    this.sendDoc('end', '{}');
    run.sent = true;
    void this.applyIfComplete();
  }

  // ---- receiving

  private part(m: Extract<SyncMessage, { k: 'part' }>) {
    const run = this.run!;
    if (!this.ready) {
      this.early.push(m);
      return;
    }
    if (m.seq !== this.inSeq || typeof m.d !== 'string' || this.inDoc.length + m.d.length > MAX_DOC_CHARS) return this.fail('The sync got out of step. Nothing was changed; try again.');
    this.inSeq++;
    run.heard = true;
    this.touch();
    this.send({ t: 'sync', k: 'ack', seq: m.seq });
    this.inDoc += m.d;
    if (!m.last) return;
    const text = this.inDoc;
    this.inDoc = '';
    try {
      this.document(run, m.doc, JSON.parse(text));
    } catch {
      this.fail('The other device sent something this one cannot read. Reload the site on both and try again.');
    }
  }

  private document(run: Run, doc: Doc, x: unknown) {
    if (doc === 'index') {
      const theirs = validIndex(x);
      if (!theirs || run.theirs) throw new Error('bad index');
      run.theirs = theirs;
      run.expected = Object.keys(run.index).reduce((n, t) => {
        const mine = new Map(Object.entries(run.index[t as Table]));
        return n + Object.entries(theirs[t as Table]).filter(([k, h]) => mine.get(k) !== h).length;
      }, 0);
      this.progress(run);
      void this.sendRecords(run, missingFrom(run.data, run.index, theirs));
    } else if (doc === 'records') {
      if (!run.theirs || !Array.isArray(x)) throw new Error('bad records');
      for (const r of x as unknown[]) {
        const ok = Array.isArray(r) ? validRecord(r[0], r[1]) : undefined;
        if (ok) run.received.push(ok);
        else run.rejected++;
      }
      this.progress(run);
    } else {
      run.ended = true;
      void this.applyIfComplete();
    }
  }

  private progress(run: Run) {
    this.onState({ phase: 'running', done: run.received.length + run.rejected, total: run.expected });
  }

  private async applyIfComplete() {
    const run = this.run;
    if (!run?.theirs || !run.ended || !run.sent || run.applying) return;
    run.applying = true;
    this.touch();
    if (run.rejected) console.warn(`Sync: skipped ${run.rejected} damaged records`);
    try {
      const applied = await applyLibrary(rebuild(run.data, run.index, run.theirs, run.received), this.db);
      run.applied = applied;
      if (this.run !== run) return;
      this.send({ t: 'sync', k: 'done', counts: applied.counts });
      this.finishIfComplete();
    } catch (e) {
      console.error('Sync failed', e);
      if (this.run === run) this.fail(`Could not save the synced library: ${(e as Error).message}`);
    }
  }

  private finishIfComplete() {
    const run = this.run;
    if (!run?.applied || !run.there) return;
    this.end();
    this.onState({ phase: 'done', here: run.applied.counts, there: run.there, aliases: run.applied.aliases });
  }
}
