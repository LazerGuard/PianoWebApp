import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { PianoDb } from '../core/db';
import { synthPerformance } from '../core/testing/synth';
import type { PracticeTask } from '../core/types';
import { askClaudeForPlan, buildCoachPrompt } from './ai';
import { generateTasks, mergeRanges, parseCleanRuns, taskUsesMetronome, updateTaskProgress } from './rules';
import { dismiss, getTasks, markDone, refreshTasksAfterSession } from './store';
import { analyzeSession, computeBarStats } from './stats';
import { createFollower } from '../matcher/follow';
import type { PlayedNote, Session } from '../core/types';
import { at, makeSession, segmented, testSong } from './testing/fixtures';

const song = testSong(8);
const NOW = '2026-02-01T00:00:00.000Z';
const clean = (o = {}) => synthPerformance(song, { startMs: 1000, ...o });
const sess = (i: number, played = clean(), o: Parameters<typeof makeSession>[2] extends infer T ? Partial<T> : never = {}) =>
  makeSession(song, played, { at: at(i), refStartMs: 1000, ...o });
const tasksFor = (sessions: ReturnType<typeof sess>[], existing: PracticeTask[] = []) =>
  generateTasks(song, computeBarStats(song, sessions), existing, NOW);

/** A follow-mode ('free') session as the Practise page saves it. */
function followSession(played: PlayedNote[], i = 0): Session {
  const f = createFollower(song);
  played.forEach((n, k) => f.onNote(n, k));
  f.finish();
  return {
    id: `follow-${i}`, songId: song.id, startedAt: at(i), endedAt: at(i), played, matches: f.records(), jumps: f.jumps(),
    settings: { mode: 'free', hands: 'both', tempoPct: Math.round((100 * (f.tempoBpm() ?? song.tempoBpm)) / song.tempoBpm) },
  };
}

describe('stats', () => {
  it('follow sessions: slow playing is not a hesitation, a real pause is, a jump is not', () => {
    const slow = analyzeSession(song, followSession(clean({ tempoPct: 50, jitterMs: 15 })));
    expect([...slow.values()].reduce((a, b) => a + b.both.hesitations, 0)).toBe(0);
    expect(slow.get(3)!.both.accuracy).toBe(1);
    const paused = analyzeSession(song, followSession(clean({ tempoPct: 50, hesitateBeforeMeasures: [5], hesitateMs: 2500 })));
    expect(paused.get(5)!.both.hesitations).toBe(1);
    expect([...paused.values()].reduce((a, b) => a + b.both.hesitations, 0)).toBe(1);
    // bars 1-4, then (after a pause) back to bar 2
    const a = synthPerformance(song, { toMeasure: 4, startMs: 1000 });
    const b = synthPerformance(song, { fromMeasure: 2, toMeasure: 3, startMs: a[a.length - 1].onMs + 2500, seed: 3 });
    const s = followSession([...a, ...b]);
    expect(s.jumps).toEqual([expect.objectContaining({ fromMeasure: 4, toMeasure: 2 })]);
    const jumped = analyzeSession(song, s);
    expect([...jumped.values()].reduce((x, y) => x + y.both.hesitations, 0)).toBe(0);
    expect(jumped.get(2)!.replays).toBe(1);
    expect(jumped.get(2)!.both.expected).toBe(2 * song.notes.filter((n) => n.measure === 2).length);
  });


  it('counts a clean run as 100% accurate with no hesitations', () => {
    const a = analyzeSession(song, sess(0));
    const bar = a.get(2)!;
    expect(bar.both.expected).toBe(song.notes.filter((n) => n.measure === 2).length);
    expect(bar.both.accuracy).toBe(1);
    expect(bar.both.hesitations).toBe(0);
    expect(bar.both.timingStd).toBeLessThan(5);
    expect(bar.L.expected).toBe(2);
    expect(bar.R.expected).toBe(4);
  });

  it('counts missed notes per hand', () => {
    const played = segmented(song, [{ from: 1, to: 2 }, { from: 3, to: 4, hands: 'R' }, { from: 5, to: 8 }]);
    const bar = analyzeSession(song, sess(0, played, { refStartMs: 1000 })).get(3)!;
    expect(bar.L.missed).toBe(2);
    expect(bar.L.accuracy).toBe(0);
    expect(bar.R.accuracy).toBe(1);
    expect(bar.both.accuracy).toBeCloseTo(4 / 6);
  });

  it('measures mean timing offset and counts hesitations and replays', () => {
    const played = clean({ hesitateBeforeMeasures: [5], hesitateMs: 1000 });
    const s = sess(0, played, { hesitate: { measures: [5], ms: 1000 }, jumps: [{ atMs: 5000, fromMeasure: 6, toMeasure: 5 }] });
    const a = analyzeSession(song, s);
    expect(a.get(5)!.both.hesitations).toBe(1);
    expect(a.get(6)!.both.hesitations).toBe(0);
    expect(a.get(5)!.replays).toBe(1);
    const early = sess(0, clean({ startMs: 940 }));
    expect(analyzeSession(song, early).get(2)!.both.timingMean).toBeCloseTo(-60, 0);
  });

  it('skips timing in wait mode but counts long pauses before a bar', () => {
    const played = clean({ hesitateBeforeMeasures: [4], hesitateMs: 6000 });
    const s = sess(0, played, { mode: 'wait', hesitate: { measures: [4], ms: 6000 } });
    const a = analyzeSession(song, s);
    expect(a.get(2)!.both.timingN).toBe(0);
    expect(a.get(4)!.both.hesitations).toBe(1);
  });

  it('rolls up the last N sessions, weighting recent ones more', () => {
    const bad = segmented(song, [{ from: 1, to: 2, hands: 'R' }, { from: 3, to: 8 }]);
    const sessions = [sess(0, bad), sess(1), sess(2)];
    const weighted = computeBarStats(song, sessions).bars[0].both.accuracy!;
    const last1 = computeBarStats(song, sessions, { lastN: 1 }).bars[0].both.accuracy!;
    expect(last1).toBe(1);
    expect(weighted).toBeGreaterThan(0.6);
    expect(weighted).toBeLessThan(1);
    expect(computeBarStats(song, sessions, { lastN: 2 }).sessionsUsed).toBe(2);
  });
});

describe('rules', () => {
  it('merges adjacent bars into ranges of at most 4', () => {
    expect(mergeRanges([2, 3, 4, 5, 6, 7, 9])).toEqual([[2, 5], [6, 7], [9, 9]]);
    expect(mergeRanges([1, 3])).toEqual([[1, 1], [3, 3]]);
  });

  it('low accuracy in one hand: slow, hands separate, wait mode', () => {
    const played = segmented(song, [{ from: 1, to: 2 }, { from: 3, to: 4, hands: 'R' }, { from: 5, to: 8 }]);
    const t = tasksFor([sess(0, played), sess(1, played)]);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ rule: 'low-accuracy', hands: 'L', measures: [3, 4], tempoPct: 60, mode: 'wait', status: 'open' });
    expect(t[0].reason).toBe('Bars 3\u20134, left hand: 0% of notes right. Practise slowly with hands separate.');
  });

  it('splits long problem runs into ranges of at most 4 bars', () => {
    const played = segmented(song, [{ from: 1, to: 1 }, { from: 2, to: 7, hands: 'R' }, { from: 8, to: 8 }]);
    const t = generateTasks(song, computeBarStats(song, [sess(0, played)]), [], NOW);
    // 6 problem bars -> [2,5] and [6,7]; cap leaves both
    expect(t.map((x) => x.measures).sort()).toEqual([[2, 5], [6, 7]]);
  });

  it('uneven timing: play-along at 70%', () => {
    const played = segmented(song, [{ from: 1, to: 4 }, { from: 5, to: 6, jitterMs: 110 }, { from: 7, to: 8 }]);
    const t = tasksFor([sess(0, played)]).filter((x) => x.rule === 'timing-spread');
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ hands: 'both', tempoPct: 70, mode: 'playalong' });
    expect(t[0].measures[0]).toBeGreaterThanOrEqual(5);
  });

  it('steady rushing mentions "ahead", dragging mentions "behind", and both want a metronome', () => {
    const rush = segmented(song, [{ from: 1, to: 2 }, { from: 3, to: 4, startMs: -70 }, { from: 5, to: 8 }]);
    const r = tasksFor([sess(0, rush)]).find((x) => x.rule === 'rushing')!;
    expect(r.measures).toEqual([3, 4]);
    expect(r.reason).toContain('ahead');
    expect(r.reason).toContain('metronome');
    expect(taskUsesMetronome(r)).toBe(true);
    const drag = segmented(song, [{ from: 1, to: 2 }, { from: 3, to: 4, startMs: 70 }, { from: 5, to: 8 }]);
    const d = tasksFor([sess(0, drag)]).find((x) => x.rule === 'dragging')!;
    expect(d.reason).toContain('behind');
  });

  it('hesitation: loops the two bars around the gap', () => {
    const played = clean({ hesitateBeforeMeasures: [5], hesitateMs: 1000 });
    const t = tasksFor([sess(0, played, { hesitate: { measures: [5], ms: 1000 } })]);
    const h = t.find((x) => x.rule === 'hesitation')!;
    expect(h.measures).toEqual([4, 5]);
    expect(h.reason).toContain('bar 5');
  });

  it('hands fine alone but not together: both hands slowly', () => {
    const alone = [sess(0, clean({ hands: 'L' }), { hands: 'L' }), sess(1, clean({ hands: 'R' }), { hands: 'R' })];
    const bad = segmented(song, [{ from: 1, to: 5 }, { from: 6, to: 7, missRate: 0.6 }, { from: 8, to: 8 }]);
    const t = tasksFor([...alone, sess(2, bad), sess(3, bad)]);
    const h = t.find((x) => x.rule === 'hands-together')!;
    expect(h).toBeDefined();
    expect(h).toMatchObject({ hands: 'both', tempoPct: 60, measures: [6, 7] });
    expect(t.some((x) => x.rule === 'low-accuracy')).toBe(false);
  });

  it('never exceeds 3 open tasks per song and does not duplicate open tasks', () => {
    const played = segmented(song, [{ from: 1, to: 1, startMs: 70 }, { from: 2, to: 3, hands: 'R' }, { from: 4, to: 5, jitterMs: 120 },
      { from: 6, to: 6, startMs: -70 }, { from: 7, to: 8, hands: 'L' }]);
    const sessions = [sess(0, played)];
    const first = tasksFor(sessions);
    expect(first.length).toBe(3);
    expect(first[0].priority!).toBeGreaterThanOrEqual(first[1].priority!);
    expect(tasksFor(sessions, first)).toEqual([]);
    expect(tasksFor(sessions, first.slice(0, 2)).length).toBeLessThanOrEqual(1);
    const closed = first.map((t) => ({ ...t, status: 'done' as const, doneAt: '2025-12-01T00:00:00.000Z' }));
    expect(tasksFor(sessions, closed).length).toBeGreaterThan(0);
  });

  it('closes a task after 3 clean runs; sloppy or slower runs do not count', () => {
    const miss = segmented(song, [{ from: 1, to: 2 }, { from: 3, to: 4, hands: 'R' }, { from: 5, to: 8 }]);
    const task = generateTasks(song, computeBarStats(song, [sess(0, miss)]), [], at(50))[0];
    expect(task.rule).toBe('low-accuracy');
    const run = (i: number, o = {}) => {
      const played = synthPerformance(song, { hands: 'L', fromMeasure: 3, toMeasure: 4, tempoPct: 60, startMs: 1000, ...o });
      return makeSession(song, played, { at: at(100 + i), hands: 'L', tempoPct: 60, mode: 'wait', from: 3, to: 4, refStartMs: 1000 });
    };
    let tasks = [task];
    const slow = makeSession(song, synthPerformance(song, { hands: 'L', fromMeasure: 3, toMeasure: 4, tempoPct: 40 }), { at: at(99), hands: 'L', tempoPct: 40, mode: 'wait', from: 3, to: 4 });
    tasks = updateTaskProgress(tasks, slow, song);
    expect(parseCleanRuns(tasks[0].target).done).toBe(0);
    const sloppy = run(0, { missRate: 0.5 });
    tasks = updateTaskProgress(tasks, sloppy, song);
    expect(parseCleanRuns(tasks[0].target).done).toBe(0);
    tasks = updateTaskProgress(tasks, run(1), song);
    expect(tasks[0].target).toBe('3 clean runs (1/3)');
    tasks = updateTaskProgress(tasks, run(2), song);
    expect(tasks[0].status).toBe('open');
    tasks = updateTaskProgress(tasks, run(3), song);
    expect(tasks[0].status).toBe('done');
    expect(tasks[0].doneAt).toBeTruthy();
  });

  it('timing-spread tasks raise tempo 5% after each clean run', () => {
    const base: PracticeTask = {
      id: 't', songId: song.id, measures: [5, 6], hands: 'both', tempoPct: 70, mode: 'playalong', reason: 'x', rule: 'timing-spread',
      target: '3 clean runs (0/3)', status: 'open', createdAt: at(0),
    };
    const played = synthPerformance(song, { fromMeasure: 5, toMeasure: 6, tempoPct: 70, startMs: 1000 });
    const s = makeSession(song, played, { at: at(1), tempoPct: 70, from: 5, to: 6, refStartMs: 1000 });
    const out = updateTaskProgress([base], s, song)[0];
    expect(out.tempoPct).toBe(75);
    expect(out.target).toBe('3 clean runs (1/3)');
  });
});

describe('ai', () => {
  const stats = computeBarStats(song, [sess(0, segmented(song, [{ from: 1, to: 2 }, { from: 3, to: 4, hands: 'R' }, { from: 5, to: 8 }]))]);
  const open = generateTasks(song, stats, [], NOW);
  const reply = (obj: unknown, init: Partial<{ ok: boolean; stop_reason: string }> = {}) =>
    (async () => ({ ok: init.ok ?? true, json: async () => ({ stop_reason: init.stop_reason ?? 'end_turn', content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] }) })) as unknown as typeof fetch;
  const good = {
    explanation: 'Work the left hand first.',
    tasks: [{ id: 'new1', startBar: 5, endBar: 6, hands: 'both', tempoPct: 70, mode: 'playalong', reason: 'Smooth out the join.' }],
    sessionPlan: [{ minutes: 8, taskId: open[0].id, what: 'Left hand slowly' }, { minutes: 8, taskId: 'new1', what: 'Join' }, { minutes: 30, taskId: open[0].id, what: 'Again' }],
  };

  it('sends only rolled-up stats', () => {
    const p = buildCoachPrompt(song, stats, open);
    expect(p).toContain('"bar":3');
    expect(p).not.toContain('onMs');
    expect(p).not.toContain('velocity":');
  });

  it('returns a validated plan, capped at 20 minutes', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const f = (async (url: string, init: RequestInit) => { seen = { url, init }; return reply(good)(url, init); }) as unknown as typeof fetch;
    const plan = await askClaudeForPlan('sk-test', song, stats, open, { fetchImpl: f, now: NOW });
    expect(plan).not.toBeNull();
    expect(plan!.tasks).toHaveLength(1);
    expect(plan!.tasks[0]).toMatchObject({ rule: 'ai-plan', status: 'open', measures: [5, 6] });
    expect(plan!.sessionPlan[1].taskId).toBe(plan!.tasks[0].id);
    expect(plan!.sessionPlan.reduce((a, p) => a + p.minutes, 0)).toBe(20);
    const h = seen!.init.headers as Record<string, string>;
    expect(h['x-api-key']).toBe('sk-test');
    expect(h['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(JSON.parse(seen!.init.body as string).model).toBe('claude-sonnet-5-5');
  });

  it('falls back to null on any failure', async () => {
    const run = (f: typeof fetch) => askClaudeForPlan('k', song, stats, open, { fetchImpl: f, now: NOW });
    expect(await run((async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toBeNull();
    expect(await run(reply(good, { ok: false }))).toBeNull();
    expect(await run(reply('not json'))).toBeNull();
    expect(await run(reply(good, { stop_reason: 'refusal' }))).toBeNull();
    expect(await run(reply({ explanation: 'x', tasks: [], sessionPlan: [{ minutes: 5, taskId: 'unknown', what: 'x' }] }))).toBeNull();
    expect(await run(reply({ tasks: [] }))).toBeNull();
    // invalid task is dropped but the plan survives
    const bad = { ...good, tasks: [{ ...good.tasks[0], endBar: 99 }] };
    const p = await run(reply(bad));
    expect(p!.tasks).toHaveLength(0);
    expect(p!.sessionPlan).toHaveLength(2); // the reference to the dropped task is ignored
  });
});

describe('store', () => {
  it('refreshes tasks after a session, marks done and dismisses', async () => {
    const d = new PianoDb('test-' + Math.random());
    await d.songs.put(song);
    const miss = segmented(song, [{ from: 1, to: 2 }, { from: 3, to: 4, hands: 'R' }, { from: 5, to: 8 }]);
    const s1 = sess(0, miss);
    await d.sessions.put(s1);
    const tasks = await refreshTasksAfterSession(s1, d, at(1));
    expect(tasks).toHaveLength(1);
    expect((await getTasks(song.id, d))[0].rule).toBe('low-accuracy');
    // same stats again: no duplicate
    expect(await refreshTasksAfterSession(s1, d, at(2))).toHaveLength(1);
    await markDone(tasks[0].id, d, at(3));
    expect((await getTasks(song.id, d))[0].status).toBe('done');
    await d.tasks.clear();
    const t2 = await refreshTasksAfterSession(s1, d, at(4));
    await dismiss(t2[0].id, d, at(5));
    const after = await getTasks(song.id, d);
    expect(after[0]).toMatchObject({ status: 'done', target: 'dismissed' });
    expect(await refreshTasksAfterSession(s1, d, at(6))).toHaveLength(1); // dismissed one only; nothing new
  });
});
