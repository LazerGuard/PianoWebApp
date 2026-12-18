// Optional AI layer. Only rolled-up statistics are sent, never raw MIDI. Any failure returns null.
import type { HandsSetting, PracticeTask, Song } from '../core/types';
import type { BarStat, HandStats, SongStats } from './stats';

export const DEFAULT_MODEL = 'claude-sonnet-5-5';
const API_URL = 'https://api.anthropic.com/v1/messages';
const SESSION_MINUTES = 20;
const MAX_AI_TASKS = 5;

export type SessionPlanItem = { minutes: number; taskId: string; what: string };
export type CoachPlan = { tasks: PracticeTask[]; explanation: string; sessionPlan: SessionPlanItem[] };
export type AskOptions = { model?: string; fetchImpl?: typeof fetch; signal?: AbortSignal; now?: string };

export const COACH_SYSTEM_PROMPT =
  'You are a warm, practical piano teacher. You get rolled-up statistics for one piece (percentages and millisecond timing, per bar) and the practice tasks already suggested. ' +
  'Write a plain, encouraging 20-minute practice plan. Prefer the existing tasks; add a task only when it fills a real gap. Be specific about bars and hands. Bar numbers are 1-based. Timing offsets are positive when the player is late.';

const r1 = (x: number | null) => (x === null ? null : Math.round(x * 100) / 100);
const r0 = (x: number | null) => (x === null ? null : Math.round(x));
const handSummary = (s: HandStats) => (s.expected > 0 ? { acc: r1(s.accuracy), miss: r1(s.missed), wrong: r1(s.wrong) } : null);

function barSummary(b: BarStat) {
  if (b.both.expected === 0) return null;
  return {
    bar: b.measure,
    L: handSummary(b.L), R: handSummary(b.R), together: handSummary(b.together),
    timingMeanMs: r0(b.both.timingMean), timingStdMs: r0(b.both.timingStd),
    hesitations: r1(b.both.hesitations), replays: r1(b.replays), velocityStd: r0(b.both.velocityStd),
  };
}

/** The user message: song info, per-bar rolled-up stats and the current rule-based tasks. */
export function buildCoachPrompt(song: Song, stats: SongStats, tasks: PracticeTask[]): string {
  const payload = {
    song: { title: song.title, composer: song.composer, level: song.level, tempoBpm: song.tempoBpm, bars: song.measures.length },
    sessionsAnalysed: stats.sessionsUsed,
    bars: stats.bars.map(barSummary).filter((b) => b !== null),
    openTasks: tasks.filter((t) => t.status === 'open').map((t) => ({
      id: t.id, bars: t.measures, hands: t.hands, tempoPct: t.tempoPct, mode: t.mode, rule: t.rule, reason: t.reason,
    })),
  };
  return `Plan a ${SESSION_MINUTES}-minute practice session for this piece.\n\n${JSON.stringify(payload)}\n\n` +
    'Reply with the JSON object only. In "tasks" list any new tasks (give each a short local id). In "sessionPlan" use either those local ids or the ids of the open tasks; minutes should add up to about 20.';
}

const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['explanation', 'tasks', 'sessionPlan'],
  properties: {
    explanation: { type: 'string' },
    tasks: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['id', 'startBar', 'endBar', 'hands', 'tempoPct', 'mode', 'reason'],
        properties: {
          id: { type: 'string' }, startBar: { type: 'integer' }, endBar: { type: 'integer' },
          hands: { type: 'string', enum: ['L', 'R', 'both'] }, tempoPct: { type: 'integer' },
          mode: { type: 'string', enum: ['wait', 'playalong'] }, reason: { type: 'string' },
        },
      },
    },
    sessionPlan: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['minutes', 'taskId', 'what'],
        properties: { minutes: { type: 'number' }, taskId: { type: 'string' }, what: { type: 'string' } },
      },
    },
  },
} as const;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Validate the model's JSON. Returns null when no usable plan can be built. */
export function parsePlan(raw: unknown, song: Song, existing: PracticeTask[], now: string): CoachPlan | null {
  if (!isObj(raw) || typeof raw.explanation !== 'string' || !Array.isArray(raw.sessionPlan)) return null;
  const nBars = song.measures.length;
  const idMap = new Map<string, string>(existing.filter((t) => t.status === 'open').map((t) => [t.id, t.id]));
  const tasks: PracticeTask[] = [];
  for (const t of Array.isArray(raw.tasks) ? raw.tasks : []) {
    if (tasks.length >= MAX_AI_TASKS) break;
    if (!isObj(t) || typeof t.id !== 'string' || typeof t.reason !== 'string' || !t.reason.trim()) continue;
    const a = Number(t.startBar), b = Number(t.endBar);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b > nBars || a > b) continue;
    if (t.hands !== 'L' && t.hands !== 'R' && t.hands !== 'both') continue;
    if (t.mode !== 'wait' && t.mode !== 'playalong') continue;
    const tempo = Number(t.tempoPct);
    if (!Number.isFinite(tempo)) continue;
    const id = `ai:${song.id}:${Date.parse(now)}:${tasks.length}`;
    idMap.set(t.id, id);
    tasks.push({
      id, songId: song.id, measures: [a, b], hands: t.hands as HandsSetting, tempoPct: Math.min(100, Math.max(40, Math.round(tempo))),
      mode: t.mode, reason: t.reason.trim(), rule: 'ai-plan', target: '3 clean runs (0/3)', status: 'open', createdAt: now, priority: 0,
    });
  }
  const plan: SessionPlanItem[] = [];
  let remaining = SESSION_MINUTES;
  for (const p of raw.sessionPlan) {
    if (remaining <= 0) break;
    if (!isObj(p) || typeof p.taskId !== 'string' || typeof p.what !== 'string') continue;
    const taskId = idMap.get(p.taskId);
    const minutes = Number(p.minutes);
    if (!taskId || !Number.isFinite(minutes) || minutes <= 0) continue;
    const m = Math.min(Math.round(minutes * 10) / 10, remaining);
    plan.push({ minutes: m, taskId, what: p.what });
    remaining -= m;
  }
  if (!plan.length) return null;
  return { tasks, explanation: raw.explanation, sessionPlan: plan };
}

/** Ask Claude for a 20-minute plan. Returns null on any failure (network, HTTP, refusal, bad JSON). */
export async function askClaudeForPlan(
  apiKey: string, song: Song, stats: SongStats, tasks: PracticeTask[], opts: AskOptions = {},
): Promise<CoachPlan | null> {
  try {
    const doFetch = opts.fetchImpl ?? globalThis.fetch;
    const res = await doFetch(API_URL, {
      method: 'POST',
      signal: opts.signal,
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: opts.model ?? DEFAULT_MODEL,
        max_tokens: 8000,
        system: COACH_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: buildCoachPrompt(song, stats, tasks) }],
        output_config: { effort: 'low', format: { type: 'json_schema', schema: PLAN_SCHEMA } },
      }),
    });
    if (!res.ok) return null;
    const json: unknown = await res.json();
    if (!isObj(json) || json.stop_reason === 'refusal' || json.stop_reason === 'max_tokens' || !Array.isArray(json.content)) return null;
    const block = json.content.find((c) => isObj(c) && c.type === 'text' && typeof c.text === 'string');
    if (!isObj(block)) return null;
    return parsePlan(JSON.parse(block.text as string), song, tasks, opts.now ?? new Date().toISOString());
  } catch {
    return null;
  }
}
