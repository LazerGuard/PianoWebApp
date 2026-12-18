// Reads one page image with the Claude Messages API, called with fetch directly from the browser.
// The answer is constrained to PAGE_SCHEMA with structured outputs (output_config.format) and streamed,
// because a dense page can produce a long answer.
import { parsePageReading, MalformedReadingError } from './notation';
import { PAGE_SCHEMA, SYSTEM_PROMPT, userInstruction } from './prompt';
import type { PageReading } from './types';

export const API_URL = 'https://api.anthropic.com/v1/messages';
export const API_VERSION = '2026-10-21';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export type PhotoModel = {
  id: string;
  label: string;
  inputPerMTok: number; // USD
  outputPerMTok: number;
  /** Server-side refusal fallback is available for this model. */
  fallbacks: boolean;
};

export const PHOTO_MODELS: PhotoModel[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (most accurate)', inputPerMTok: 4, outputPerMTok: 20, fallbacks: true },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (cheaper)', inputPerMTok: 2, outputPerMTok: 10, fallbacks: true },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (cheapest, least accurate)', inputPerMTok: 0.1, outputPerMTok: 0.5, fallbacks: false },
];
export const DEFAULT_MODEL = PHOTO_MODELS[0].id;

export const modelInfo = (id: string): PhotoModel => PHOTO_MODELS.find((m) => m.id === id) ?? PHOTO_MODELS[0];

// Rough per-page token use: one high-resolution image (<= 4784 visual tokens) + prompt in,
// the JSON transcription plus thinking out. Dense pages can use several times more output.
const EST_INPUT_TOKENS = 4784 + 2600;
const EST_OUTPUT_TOKENS = 12000;

export function estimatePageCostUsd(modelId: string): number {
  const m = modelInfo(modelId);
  return (EST_INPUT_TOKENS * m.inputPerMTok + EST_OUTPUT_TOKENS * m.outputPerMTok) / 1e6;
}

export function usageCostUsd(modelId: string, usage: Usage): number {
  const m = modelInfo(modelId);
  return (usage.inputTokens * m.inputPerMTok + usage.outputTokens * m.outputPerMTok) / 1e6;
}

export type Usage = { inputTokens: number; outputTokens: number };

export type ReadErrorKind = 'auth' | 'rate_limit' | 'overloaded' | 'bad_request' | 'server' | 'network' | 'refusal' | 'truncated' | 'malformed' | 'aborted';

export class PhotoReadError extends Error {
  kind: ReadErrorKind;
  status?: number;
  retryable: boolean;
  constructor(kind: ReadErrorKind, message: string, opts: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.kind = kind;
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
  }
}

/** Turns an HTTP error status (and the API's error body, if any) into a readable error. */
export function errorForStatus(status: number, apiType?: string, apiMessage?: string): PhotoReadError {
  const detail = apiMessage ? ` (${apiMessage})` : '';
  if (status === 401) return new PhotoReadError('auth', 'The API key was rejected (401). Check that it was copied completely, or create a new key in the Claude Console.', { status });
  if (status === 403) return new PhotoReadError('auth', `This API key isn't allowed to use this model (403)${detail}.`, { status });
  if (status === 402) return new PhotoReadError('bad_request', `Billing problem on the API account (402)${detail}. Check credits in the Claude Console.`, { status });
  if (status === 413) return new PhotoReadError('bad_request', 'The photo is too large to send (413). Crop it or use a smaller image.', { status });
  if (status === 429) return new PhotoReadError('rate_limit', `Too many requests right now (429)${detail}. Wait a minute, then retry this page.`, { status, retryable: true });
  if (status === 529 || apiType === 'overloaded_error') return new PhotoReadError('overloaded', 'Claude is overloaded at the moment (529). Try this page again in a minute.', { status, retryable: true });
  if (status >= 500) return new PhotoReadError('server', `The Claude API had a server error (${status}). Try again shortly.`, { status, retryable: true });
  return new PhotoReadError('bad_request', `The request was rejected (${status})${detail}.`, { status });
}

export type ReadPageOptions = {
  apiKey: string;
  imageBase64: string; // JPEG, no data: prefix
  mediaType?: 'image/jpeg' | 'image/png' | 'image/webp';
  model?: string;
  pageNumber?: number;
  pageCount?: number;
  previous?: { keySignatureFifths: number; timeSignature: [number, number]; nextMeasureNumber: number };
  signal?: AbortSignal;
  /** Automatic retries for 429 / 529 / 5xx before giving up. Default 2. */
  retries?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (info: { outputTokens: number; chars: number }) => void;
};

export type ReadPageResult = { reading: PageReading; usage: Usage; model: string; stopReason: string };

export function buildRequest(opts: ReadPageOptions): { url: string; init: RequestInit; body: Record<string, unknown> } {
  const model = modelInfo(opts.model ?? DEFAULT_MODEL);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-api-key': opts.apiKey.trim(),
    'anthropic-version': API_VERSION,
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  const body: Record<string, unknown> = {
    model: model.id,
    max_tokens: 64000,
    stream: true,
    system: SYSTEM_PROMPT,
    output_config: { effort: 'high', format: { type: 'json_schema', schema: PAGE_SCHEMA } },
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: opts.mediaType ?? 'image/jpeg', data: opts.imageBase64 } },
          { type: 'text', text: userInstruction(opts.pageNumber ?? 1, opts.pageCount ?? 1, opts.previous) },
        ],
      },
    ],
  };
  if (model.fallbacks) {
    // On a safety-classifier decline, the API re-runs the request on a fallback model in the same call.
    headers['anthropic-beta'] = FALLBACK_BETA;
    body.fallbacks = 'default';
  }
  return { url: API_URL, body, init: { method: 'POST', headers, body: JSON.stringify(body), signal: opts.signal } };
}

type Collected = { text: string; stopReason: string; usage: Usage; model: string };

/** Collects the final JSON text from a message (non-streamed body). Text before a fallback block is discarded. */
function collectMessage(msg: Record<string, unknown>): Collected {
  const content = Array.isArray(msg.content) ? (msg.content as Record<string, unknown>[]) : [];
  let text = '';
  for (const b of content) {
    if (b.type === 'fallback') text = '';
    else if (b.type === 'text' && typeof b.text === 'string') text += b.text;
  }
  const u = (msg.usage ?? {}) as Record<string, number>;
  return {
    text,
    stopReason: String(msg.stop_reason ?? ''),
    usage: { inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), outputTokens: u.output_tokens ?? 0 },
    model: String(msg.model ?? ''),
  };
}

/** Reads a Messages API server-sent-event stream. */
async function collectStream(res: Response, onProgress?: ReadPageOptions['onProgress']): Promise<Collected> {
  if (!res.body) throw new PhotoReadError('network', 'The response had no body.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const blocks: { type: string; text: string }[] = [];
  const out: Collected = { text: '', stopReason: '', usage: { inputTokens: 0, outputTokens: 0 }, model: '' };
  let buf = '';
  let chars = 0;
  const handle = (data: string) => {
    let ev: Record<string, any>;
    try {
      ev = JSON.parse(data);
    } catch {
      return;
    }
    switch (ev.type) {
      case 'message_start': {
        const u = ev.message?.usage ?? {};
        out.model = ev.message?.model ?? '';
        out.usage.inputTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        out.usage.outputTokens = u.output_tokens ?? 0;
        break;
      }
      case 'content_block_start':
        blocks[ev.index] = { type: ev.content_block?.type ?? '', text: ev.content_block?.text ?? '' };
        break;
      case 'content_block_delta':
        if (ev.delta?.type === 'text_delta' && blocks[ev.index]) {
          blocks[ev.index].text += ev.delta.text;
          chars += ev.delta.text.length;
          onProgress?.({ outputTokens: out.usage.outputTokens, chars });
        }
        break;
      case 'message_delta':
        if (ev.delta?.stop_reason) out.stopReason = ev.delta.stop_reason;
        if (ev.usage?.output_tokens !== undefined) out.usage.outputTokens = ev.usage.output_tokens;
        onProgress?.({ outputTokens: out.usage.outputTokens, chars });
        break;
      case 'error':
        throw errorForStatus(ev.error?.type === 'overloaded_error' ? 529 : ev.error?.type === 'rate_limit_error' ? 429 : 500, ev.error?.type, ev.error?.message);
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (line.startsWith('data:')) handle(line.slice(5).trim());
    }
    if (done) break;
  }
  if (buf.startsWith('data:')) handle(buf.slice(5).trim());
  let text = '';
  for (const b of blocks) {
    if (!b) continue;
    if (b.type === 'fallback') text = '';
    else if (b.type === 'text') text += b.text;
  }
  out.text = text;
  return out;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Sends one page image to Claude and returns the validated transcription. Throws PhotoReadError. */
export async function readPage(opts: ReadPageOptions): Promise<ReadPageResult> {
  if (!opts.apiKey?.trim()) throw new PhotoReadError('auth', 'No API key is set. Add your Anthropic API key first.');
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const { url, init } = buildRequest(opts);
  const maxRetries = opts.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await doFetch(url, init);
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw new PhotoReadError('aborted', 'Cancelled.');
      throw new PhotoReadError('network', "Couldn't reach the Claude API. Check your internet connection and try again.", { retryable: true });
    }
    if (!res.ok) {
      let apiType: string | undefined;
      let apiMessage: string | undefined;
      try {
        const j = await res.json();
        apiType = j?.error?.type;
        apiMessage = j?.error?.message;
      } catch {
        /* body not JSON */
      }
      const err = errorForStatus(res.status, apiType, apiMessage);
      if (err.retryable && attempt < maxRetries) {
        const ra = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 30) * 1000 : 2000 * 2 ** attempt);
        continue;
      }
      throw err;
    }
    let collected: Collected;
    try {
      const ctype = res.headers.get('content-type') ?? '';
      collected = ctype.includes('application/json') ? collectMessage(await res.json()) : await collectStream(res, opts.onProgress);
    } catch (e) {
      if (e instanceof PhotoReadError) {
        if (e.retryable && attempt < maxRetries) {
          await sleep(2000 * 2 ** attempt);
          continue;
        }
        throw e;
      }
      if ((e as Error)?.name === 'AbortError') throw new PhotoReadError('aborted', 'Cancelled.');
      throw new PhotoReadError('network', 'The connection dropped while Claude was answering. Retry this page.', { retryable: true });
    }
    return finish(collected, opts.model ?? DEFAULT_MODEL);
  }
}

function finish(c: Collected, requestedModel: string): ReadPageResult {
  if (c.stopReason === 'refusal') throw new PhotoReadError('refusal', 'Claude declined to read this page. Try a different photo or crop.');
  if (c.stopReason === 'max_tokens') throw new PhotoReadError('truncated', 'The page was too long to transcribe in one answer. Crop it into two halves and add them as separate pages.');
  let reading: PageReading;
  try {
    reading = parsePageReading(c.text);
  } catch (e) {
    const why = e instanceof MalformedReadingError ? e.message : 'unexpected format';
    throw new PhotoReadError('malformed', `Claude's answer couldn't be used as sheet music (${why}). Retry this page.`, { retryable: true });
  }
  return { reading, usage: c.usage, model: c.model || requestedModel, stopReason: c.stopReason };
}
