// Rule-based practice tasks: turns rolled-up bar statistics into a short list of specific tasks.
import { playableNotes } from '../core/music';
import type { HandsSetting, PracticeTask, Session, Song } from '../core/types';
import { analyzeSession, rollupHand, type BarStat, type HandKey, type HandStats, type SongStats } from './stats';

export const MAX_OPEN_TASKS = 3;
export const MAX_RANGE_BARS = 4;
export const CLEAN_RUNS_NEEDED = 3;
export const ACCURACY_LOW = 0.8;
export const ACCURACY_CLEAN = 0.95;
export const HANDS_ALONE_OK = 0.9;
export const TIMING_STD_MS = 60;
export const TIMING_BIAS_MS = 40;
export const MIN_TIMING_SAMPLES = 6;
export const DISMISS_QUIET_DAYS = 7;

export type Rule = 'low-accuracy' | 'timing-spread' | 'rushing' | 'dragging' | 'hesitation' | 'hands-together';
const RULE_ORDER: Rule[] = ['low-accuracy', 'hands-together', 'hesitation', 'timing-spread', 'rushing', 'dragging'];

/** Tasks of these rules want the metronome switched on while practising. */
export const taskUsesMetronome = (t: PracticeTask) => t.rule === 'rushing' || t.rule === 'dragging';

const HAND_NAME: Record<HandsSetting, string> = { L: 'left hand', R: 'right hand', both: 'both hands' };
const pct = (x: number | null) => `${Math.round((x ?? 0) * 100)}%`;
const barsLabel = (a: number, b: number) => (a === b ? `Bar ${a}` : `Bars ${a}\u2013${b}`);

export const cleanRunsTarget = (done: number, need = CLEAN_RUNS_NEEDED) => `${need} clean runs (${done}/${need})`;
export function parseCleanRuns(target?: string): { done: number; need: number } {
  const m = /\((\d+)\/(\d+)\)/.exec(target ?? '');
  return m ? { done: Number(m[1]), need: Number(m[2]) } : { done: 0, need: CLEAN_RUNS_NEEDED };
}

/** Group bar numbers into runs of consecutive bars, each at most `maxLen` bars long. */
export function mergeRanges(bars: number[], maxLen = MAX_RANGE_BARS): [number, number][] {
  const sorted = [...new Set(bars)].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const b of sorted) {
    const last = out[out.length - 1];
    if (last && b === last[1] + 1 && b - last[0] + 1 <= maxLen) last[1] = b;
    else out.push([b, b]);
  }
  return out;
}

type Candidate = Omit<PracticeTask, 'id' | 'songId' | 'status' | 'createdAt'>;

const acc = (s: HandStats) => s.accuracy;
function aggregate(bars: BarStat[], pick: (b: BarStat) => HandStats): HandStats {
  return rollupHand(bars.map((b) => ({ w: 1, s: pick(b) })));
}
const inRange = (bars: BarStat[], [a, b]: [number, number]) => bars.filter((x) => x.measure >= a && x.measure <= b);

function candidates(song: Song, stats: SongStats): Candidate[] {
  const out: Candidate[] = [];
  const nBars = song.measures.length;
  const bars = stats.bars;
  const handsAloneAccurate = (b: BarStat) => {
    const hs = (['L', 'R'] as const).filter((h) => b.noteCount[h] > 0);
    return hs.length > 0 && hs.every((h) => b.alone[h].expected > 0 && (acc(b.alone[h]) ?? 0) >= HANDS_ALONE_OK);
  };
  const togetherBad = (b: BarStat) => b.together.expected > 0 && (acc(b.together) ?? 1) < ACCURACY_LOW;

  // 5. hands accurate alone but not together
  const togetherBars = bars.filter((b) => handsAloneAccurate(b) && togetherBad(b));
  for (const r of mergeRanges(togetherBars.map((b) => b.measure))) {
    const rb = inRange(togetherBars, r);
    const alone = Math.min(...(['L', 'R'] as const).map((h) => acc(aggregate(rb, (b) => b.alone[h])) ?? 1));
    const together = aggregate(rb, (b) => b.together);
    out.push({
      measures: r, hands: 'both', tempoPct: 60, mode: 'playalong', rule: 'hands-together', target: cleanRunsTarget(0),
      reason: `${barsLabel(...r)}: each hand is solid on its own (${pct(alone)} or better), but together it drops to ${pct(acc(together))}. Try both hands together, slowly.`,
    });
  }
  const togetherSet = new Set(togetherBars.map((b) => b.measure));

  // 1. low accuracy, one hand at a time
  for (const h of ['L', 'R'] as const) {
    const handStats = (b: BarStat) => (b.alone[h].expected > 0 ? b.alone[h] : b[h]);
    const bad = bars.filter((b) => !togetherSet.has(b.measure) && handStats(b).expected > 0 && (acc(handStats(b)) ?? 1) < ACCURACY_LOW);
    for (const r of mergeRanges(bad.map((b) => b.measure))) {
      const a = acc(aggregate(inRange(bad, r), handStats));
      out.push({
        measures: r, hands: h, tempoPct: 60, mode: 'wait', rule: 'low-accuracy', target: cleanRunsTarget(0),
        reason: `${barsLabel(...r)}, ${HAND_NAME[h]}: ${pct(a)} of notes right. Practise slowly with hands separate.`,
      });
    }
  }

  // 4. hesitation: loop the two bars around the gap
  const hesBars = bars.filter((b) => b.both.hesitations >= 1);
  const window = new Set<number>();
  for (const b of hesBars) {
    const start = Math.max(1, Math.min(b.measure - 1, nBars - 1));
    window.add(start);
    window.add(Math.min(nBars, start + 1));
  }
  for (const r of mergeRanges([...window])) {
    const hes = hesBars.filter((b) => b.measure >= r[0] && b.measure <= r[1]).map((b) => b.measure);
    const before = hes.length ? hes.join(', ') : String(r[1]);
    out.push({
      measures: r, hands: 'both', tempoPct: 70, mode: 'playalong', rule: 'hesitation', target: cleanRunsTarget(0),
      reason: `You paused before bar ${before}. Loop ${barsLabel(...r).toLowerCase()} until the move there feels automatic.`,
    });
  }

  // 2. uneven timing
  const spread = bars.filter((b) => b.both.timingN >= MIN_TIMING_SAMPLES && (b.both.timingStd ?? 0) > TIMING_STD_MS);
  for (const r of mergeRanges(spread.map((b) => b.measure))) {
    const s = aggregate(inRange(spread, r), (b) => b.both);
    out.push({
      measures: r, hands: 'both', tempoPct: 70, mode: 'playalong', rule: 'timing-spread', target: cleanRunsTarget(0),
      reason: `${barsLabel(...r)}: your timing wobbles by about ${Math.round(s.timingStd ?? 0)} ms. Play along at 70% and the tempo goes up 5% after each clean run.`,
    });
  }

  // 3. steady rushing / dragging
  for (const dir of ['rushing', 'dragging'] as const) {
    const sign = dir === 'dragging' ? 1 : -1;
    const biased = bars.filter((b) => b.both.timingN >= MIN_TIMING_SAMPLES && b.both.timingMean !== null && sign * b.both.timingMean > TIMING_BIAS_MS);
    for (const r of mergeRanges(biased.map((b) => b.measure))) {
      const s = aggregate(inRange(biased, r), (b) => b.both);
      const ms = Math.round(Math.abs(s.timingMean ?? 0));
      out.push({
        measures: r, hands: 'both', tempoPct: 80, mode: 'playalong', rule: dir, target: cleanRunsTarget(0),
        reason: `${barsLabel(...r)}: you are playing about ${ms} ms ${dir === 'rushing' ? 'ahead of' : 'behind'} the beat. Turn the metronome on and play along at 80%.`,
      });
    }
  }
  return out;
}

const overlaps = (a: [number, number], b: [number, number]) => a[0] <= b[1] && b[0] <= a[1];

/**
 * New tasks to add, given current stats. Returns only tasks that are not already open
 * (same rule and hands over an overlapping bar range). Open tasks plus returned tasks never
 * exceed MAX_OPEN_TASKS. Candidates are ranked by how many notes they affect.
 */
export function generateTasks(song: Song, stats: SongStats, existingTasks: PracticeTask[], now: string): PracticeTask[] {
  const mine = existingTasks.filter((t) => t.songId === song.id);
  const open = mine.filter((t) => t.status === 'open');
  const room = MAX_OPEN_TASKS - open.length;
  if (room <= 0) return [];
  const nowMs = Date.parse(now);
  const blocked = (c: Candidate) =>
    mine.some((t) => {
      if (t.rule !== c.rule || t.hands !== c.hands || !overlaps(t.measures, c.measures)) return false;
      if (t.status === 'open') return true;
      if (t.target === 'dismissed') return nowMs - Date.parse(t.doneAt ?? t.createdAt) < DISMISS_QUIET_DAYS * 86400000;
      // just completed by the latest session: the rolled-up stats still contain the older, weaker sessions
      return !!t.doneAt && !!stats.lastSessionAt && t.doneAt >= stats.lastSessionAt;
    });
  const affected = (c: Candidate) =>
    song.notes.filter((n) => !n.tiedFromPrevious && n.measure >= c.measures[0] && n.measure <= c.measures[1] && (c.hands === 'both' || n.hand === c.hands)).length;
  const ranked = candidates(song, stats)
    .filter((c) => !blocked(c))
    .map((c) => ({ c, n: affected(c) }))
    .sort((a, b) => b.n - a.n || RULE_ORDER.indexOf(a.c.rule as Rule) - RULE_ORDER.indexOf(b.c.rule as Rule) || a.c.measures[0] - b.c.measures[0]);
  const chosen: typeof ranked = [];
  for (const r of ranked) {
    if (chosen.length >= room) break;
    // do not stack two new tasks of the same rule/hands on the same bars
    if (chosen.some((x) => x.c.rule === r.c.rule && x.c.hands === r.c.hands && overlaps(x.c.measures, r.c.measures))) continue;
    chosen.push(r);
  }
  return chosen.map(({ c, n }) => ({
    ...c,
    id: `task:${song.id}:${c.rule}:${c.hands}:${c.measures[0]}-${c.measures[1]}:${nowMs}`,
    songId: song.id,
    status: 'open' as const,
    createdAt: now,
    priority: n,
  }));
}

/**
 * Progress rule. A session counts as one clean run for an open task when ALL hold:
 *  - it started after the task was created and is for the same song;
 *  - it was played with the task's hands (a both-hands session also covers a single-hand task; a both-hands task needs a both-hands session);
 *  - its tempo is at least the task tempo;
 *  - every bar in the task range was judged, and the task hands' accuracy over the range is at least 95%;
 *  - rule extras: timing-spread needs timing data with spread <= 60 ms; rushing/dragging needs timing data with |mean| <= 40 ms; hesitation needs no long pause.
 * Every complete pass of a looped session (MatchRecord.pass) is judged as a run of its own.
 * The run count lives in `target`, e.g. "3 clean runs (1/3)". After a clean run a timing-spread task goes up 5% in tempo (max 100).
 * After 3 clean runs the task is marked done (doneAt = end of that session).
 */
export function updateTaskProgress(tasks: PracticeTask[], newSession: Session, song: Song): PracticeTask[] {
  const runs = splitPasses(newSession).map((s) => ({ s, bars: analyzeSession(song, s) }));
  return tasks.map((t) => {
    if (t.status !== 'open' || t.songId !== song.id) return t;
    if (newSession.songId && newSession.songId !== song.id) return t;
    if (newSession.startedAt < t.createdAt) return t;
    const clean = runs.filter(({ s, bars }) => isCompletePass(t, s, song) && isCleanRun(t, s, bars, song)).length;
    if (!clean) return t;
    const { done, need } = parseCleanRuns(t.target);
    const n = done + clean;
    if (n >= need) return { ...t, status: 'done', target: cleanRunsTarget(need, need), doneAt: newSession.endedAt ?? newSession.startedAt };
    return {
      ...t,
      target: cleanRunsTarget(n, need),
      tempoPct: t.rule === 'timing-spread' ? Math.min(100, t.tempoPct + 5 * clean) : t.tempoPct,
    };
  });
}

/** One session per pass; sessions without pass numbers (follow mode, older data) stay whole. */
function splitPasses(s: Session): Session[] {
  const passes = [...new Set(s.matches.map((m) => m.pass))];
  if (passes.length < 2) return [s];
  return passes.map((p) => ({ ...s, matches: s.matches.filter((m) => m.pass === p) }));
}

/** Was every note of the task judged? An abandoned pass must not count, however well it went. */
function isCompletePass(t: PracticeTask, s: Session, song: Song): boolean {
  if (s.matches.every((m) => m.pass === undefined)) return true;
  const judged = new Set(s.matches.map((m) => m.scoreNoteId));
  return playableNotes(song, t.hands).every((n) => n.measure < t.measures[0] || n.measure > t.measures[1] || judged.has(n.id));
}

/** Does pass `pass` of a session that is still running count as a clean run for the task? Same rule as updateTaskProgress. */
export function isCleanPass(t: PracticeTask, s: Session, pass: number, song: Song): boolean {
  const one = { ...s, matches: s.matches.filter((m) => m.pass === pass) };
  return isCompletePass(t, one, song) && isCleanRun(t, one, analyzeSession(song, one), song);
}

function isCleanRun(t: PracticeTask, s: Session, bars: ReturnType<typeof analyzeSession>, song: Song): boolean {
  const h = s.settings.hands;
  if (t.hands === 'both' ? h !== 'both' : h !== 'both' && h !== t.hands) return false;
  if (s.settings.tempoPct < t.tempoPct) return false;
  const key: HandKey = t.hands;
  const parts: HandStats[] = [];
  for (let m = t.measures[0]; m <= t.measures[1]; m++) {
    if (!playableNotes(song, t.hands).some((n) => n.measure === m)) continue; // a bar of rests
    const b = bars.get(m)?.[key];
    if (!b || b.expected === 0) return false;
    parts.push(b);
  }
  if (!parts.length) return false;
  const agg = rollupHand(parts.map((p) => ({ w: 1, s: p })));
  if ((agg.accuracy ?? 0) < ACCURACY_CLEAN) return false;
  switch (t.rule) {
    case 'timing-spread': return agg.timingN > 0 && (agg.timingStd ?? Infinity) <= TIMING_STD_MS;
    case 'rushing':
    case 'dragging': return agg.timingN > 0 && Math.abs(agg.timingMean ?? Infinity) <= TIMING_BIAS_MS;
    case 'hesitation': return agg.hesitations === 0;
    default: return true;
  }
}
