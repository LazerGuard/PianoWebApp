import { describe, expect, it, vi } from 'vitest';
import { songFromText } from '../core/music';
import { compareToReference } from './accuracy';
import { checkScore } from './check';
import { buildRequest, errorForStatus, estimatePageCostUsd, PhotoReadError, readPage } from './claude';
import { grayscaleContrast, targetSize, cropToPixels } from './image';
import { eventBeats, keyName, parsePageReading, parsePitchName } from './notation';
import { stitchPages } from './stitch';
import { scoreToSong, scoreToSongWithXml } from './toSong';
import type { PageEvent, PageReading } from './types';

vi.mock('../core/musicxml', () => ({ songToMusicXml: (s: { title: string }) => `<score-partwise><!-- ${s.title} --></score-partwise>` }));

const n = (p: string, duration: PageEvent['duration'] = 'quarter', extra: Partial<PageEvent> = {}): PageEvent => ({ kind: 'note', pitches: [p], duration, dots: 0, ...extra });
const c = (ps: string[], duration: PageEvent['duration'] = 'quarter', extra: Partial<PageEvent> = {}): PageEvent => ({ kind: 'chord', pitches: ps, duration, dots: 0, ...extra });
const r = (duration: PageEvent['duration'] = 'quarter', extra: Partial<PageEvent> = {}): PageEvent => ({ kind: 'rest', duration, dots: 0, ...extra });

// Page 1: G major 3/4 with a one-beat pickup; page 2 continues and ends with a short final bar.
const page1: PageReading = {
  page: { keySignatureFifths: 1, mode: 'major', timeSignature: [3, 4], title: 'Minuet', composer: 'Anon.', tempoText: 'Moderato', tempoBpm: 96 },
  measures: [
    { number: 0, staves: { right: [n('D5')], left: [r()] } },
    { number: 1, staves: { right: [n('G4'), n('A4', 'eighth'), n('B4', 'eighth'), n('C5')], left: [c(['G2', 'D3'], 'half', { dots: 1 })] } },
    { number: 2, staves: { right: [n('D5', 'half', { tieStart: true }), n('D5')], left: [r('whole')] } },
  ],
};
const page2: PageReading = {
  page: { keySignatureFifths: 1, mode: 'major', timeSignature: [3, 4] },
  measures: [
    { number: 3, staves: { right: [n('E5', 'quarter', { tuplet: { actual: 3, normal: 2 } }), n('F#5', 'quarter', { tuplet: { actual: 3, normal: 2 } }), n('G5', 'quarter', { tuplet: { actual: 3, normal: 2 } }), n('B4', 'half')], left: [n('C3', 'half', { dots: 1, fingering: [5] })] } },
    { number: 4, timeSignature: [2, 4], keySignatureFifths: 0, uncertain: true, uncertainReason: 'blurred', staves: { right: [n('C5'), n('C5')], left: [n('C3', 'quarter', { voice: 1 }), n('E3', 'quarter', { voice: 1 }), n('C2', 'half', { voice: 2 })] } },
    { number: 5, staves: { right: [n('C5')], left: [n('C3')] } },
  ],
};

describe('notation helpers', () => {
  it('computes event durations', () => {
    expect(eventBeats({ duration: 'half', dots: 1 })).toBe(3);
    expect(eventBeats({ duration: 'quarter', dots: 2 })).toBe(1.75);
    expect(eventBeats({ duration: 'eighth', dots: 0, tuplet: { actual: 3, normal: 2 } })).toBeCloseTo(1 / 3);
  });
  it('parses pitch names leniently', () => {
    expect(parsePitchName('F#4')).toBe(66);
    expect(parsePitchName('b♭3')).toBe(58);
    expect(parsePitchName('Cx5')).toBe(74);
    expect(parsePitchName('Cb4')).toBe(59);
    expect(parsePitchName('B#3')).toBe(60);
    expect(parsePitchName('H4')).toBeNull();
  });
  it('names keys', () => {
    expect(keyName(1, 'major')).toBe('G major');
    expect(keyName(-3, 'minor')).toBe('C minor');
  });
  it('validates model output', () => {
    expect(parsePageReading(JSON.stringify(page1)).measures).toHaveLength(3);
    expect(() => parsePageReading('{"page":')).toThrow(/not valid JSON/);
    expect(() => parsePageReading({ page: { keySignatureFifths: 0, mode: 'major', timeSignature: [4, 4] }, measures: [{ number: 1, staves: { right: [{ kind: 'note', duration: 'quarter', dots: 0 }], left: [] } }] })).toThrow(/without pitches/);
    expect(() => parsePageReading({ page: { keySignatureFifths: 0, mode: 'major', timeSignature: [4, 3] }, measures: [] })).toThrow(/time signature/);
  });
});

describe('stitch, check, convert', () => {
  const score = stitchPages([page1, null, page2]);

  it('renumbers measures and carries signatures', () => {
    expect(score.measures.map((m) => m.number)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(score.measures.map((m) => m.pageIndex)).toEqual([0, 0, 0, 2, 2, 2]);
    expect(score.title).toBe('Minuet');
    expect(score.measures[4].timeSig).toEqual([2, 4]);
    expect(score.measures[4].timeSigChanged).toBe(true);
    expect(score.measures[4].keyFifths).toBe(0);
    expect(score.measures[5].timeSig).toEqual([2, 4]);
    expect(score.measures[3].timeSigChanged).toBe(false);
  });

  it('flags only real problems', () => {
    const issues = checkScore(score);
    // pickup (m1) and short last bar (m6) are allowed; m5 is uncertain; m4 right hand is 2+2 = 4 beats in 3/4.
    expect(issues.map((i) => `${i.measure}:${i.kind}:${i.staff ?? ''}`).sort()).toEqual(['4:duration:right', '5:uncertain:']);
    const bad = stitchPages([{ ...page1, measures: [...page1.measures, { number: 9, staves: { right: [n('C9')], left: [] } }] }, { ...page2 }]);
    const kinds = checkScore(bad).filter((i) => i.measure === 4).map((i) => i.kind).sort();
    expect(kinds).toEqual(['duration', 'empty', 'range']);
  });

  it('converts to a Song', () => {
    const song = scoreToSong(score, { id: 's1', createdAt: 'x' });
    expect(song.source).toBe('photo');
    expect(song.key).toBe('G major');
    expect(song.tempoBpm).toBe(96);
    expect(song.measures.map((m) => [m.startBeats, m.lengthBeats])).toEqual([[0, 1], [1, 3], [4, 3], [7, 3], [10, 2], [12, 2]]);
    const rh = song.notes.filter((x) => x.hand === 'R');
    expect(rh.slice(0, 5).map((x) => [x.pitch, x.onsetBeats, x.durationBeats])).toEqual([[74, 0, 1], [67, 1, 1], [69, 2, 0.5], [71, 2.5, 0.5], [72, 3, 1]]);
    const d5 = rh.filter((x) => x.pitch === 74);
    expect(d5.map((x) => [x.onsetBeats, !!x.tiedFromPrevious])).toEqual([[0, false], [4, false], [6, true]]);
    const triplet = rh.filter((x) => x.measure === 4);
    expect(triplet[1].onsetBeats).toBeCloseTo(7 + 2 / 3);
    expect(song.notes.find((x) => x.hand === 'L' && x.measure === 4)?.finger).toBe(5);
    // voice 2 starts at the bar start alongside voice 1
    expect(song.notes.filter((x) => x.hand === 'L' && x.measure === 5).map((x) => [x.pitch, x.onsetBeats])).toEqual([[36, 10], [48, 10], [52, 11]]);
    // sorted, ids unique
    for (let i = 1; i < song.notes.length; i++) expect(song.notes[i].onsetBeats).toBeGreaterThanOrEqual(song.notes[i - 1].onsetBeats);
    expect(new Set(song.notes.map((x) => x.id)).size).toBe(song.notes.length);
  });

  it('attaches MusicXML from the shared generator', () => {
    const song = scoreToSongWithXml(score, { title: 'My minuet' });
    expect(song.title).toBe('My minuet');
    expect(song.musicXml).toContain('My minuet');
  });
});

describe('image helpers', () => {
  it('computes the size Claude would use', () => {
    expect(targetSize(1000, 800)).toEqual({ width: 1000, height: 800 });
    const t = targetSize(3024, 4032); // phone photo, portrait
    expect(t.height).toBeGreaterThan(t.width);
    expect(Math.ceil(t.width / 28) * Math.ceil(t.height / 28)).toBeLessThanOrEqual(4784);
    expect(t.height).toBeLessThanOrEqual(2576);
    expect(Math.abs(t.width / t.height - 0.75)).toBeLessThan(0.01);
  });
  it('maps crop fractions to pixels', () => {
    expect(cropToPixels({ x: 0.1, y: 0.2, w: 0.5, h: 0.5 }, 1000, 2000)).toEqual({ sx: 100, sy: 400, sw: 500, sh: 1000 });
    expect(cropToPixels(undefined, 10, 20)).toEqual({ sx: 0, sy: 0, sw: 10, sh: 20 });
  });
  it('stretches contrast to black ink on white paper', () => {
    const px = [ [200, 190, 180], [60, 60, 60], [210, 200, 190], [205, 195, 185] ];
    const data = new Uint8ClampedArray(px.flatMap((p) => [...p, 255]));
    grayscaleContrast(data, 0, 1);
    expect(data[4]).toBe(0);
    expect(data[8]).toBe(255);
    expect(data[0]).toBe(data[1]);
  });
});

// ---- API layer (fetch mocked, no network) ----

const okJson = (text: string, stop = 'end_turn') =>
  new Response(JSON.stringify({ model: 'claude-opus-5-5', stop_reason: stop, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], usage: { input_tokens: 7000, output_tokens: 9000 } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const sse = (events: object[]) =>
  new Response(events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });

const errorResponse = (status: number, type: string, message: string) =>
  new Response(JSON.stringify({ type: 'error', error: { type, message } }), { status, headers: { 'content-type': 'application/json' } });

describe('readPage', () => {
  it('builds a browser request with structured output', () => {
    const { url, init, body } = buildRequest({ apiKey: ' sk-test ', imageBase64: 'AAAA', pageNumber: 2, pageCount: 3 });
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const h = init.headers as Record<string, string>;
    expect(h['x-api-key']).toBe('sk-test');
    expect(h['anthropic-version']).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(h['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(h['content-type']).toBe('application/json');
    expect(body.model).toBe('claude-opus-5-5');
    expect(body).not.toHaveProperty('thinking');
    expect(body).not.toHaveProperty('tool_choice');
    expect((body.output_config as { format: { type: string } }).format.type).toBe('json_schema');
    const content = (body.messages as { content: { type: string; source?: { media_type: string; data: string }; text?: string }[] }[])[0].content;
    expect(content[0].source).toEqual({ type: 'base64', media_type: 'image/jpeg', data: 'AAAA' });
    expect(content[1].text).toContain('page 2 of 3');
    expect(JSON.parse(init.body as string)).toEqual(body);
    const cheap = buildRequest({ apiKey: 'k', imageBase64: 'A', model: 'claude-haiku-5-5' });
    expect(cheap.body.model).toBe('claude-haiku-5-5');
    expect(cheap.body).not.toHaveProperty('fallbacks');
    expect(estimatePageCostUsd('claude-haiku-5-5')).toBeLessThan(estimatePageCostUsd('claude-opus-5-5'));
  });

  it('parses a JSON response', async () => {
    const fetchImpl = vi.fn(async () => okJson(JSON.stringify(page1)));
    const res = await readPage({ apiKey: 'k', imageBase64: 'A', fetchImpl });
    expect(res.reading.page.title).toBe('Minuet');
    expect(res.usage).toEqual({ inputTokens: 7000, outputTokens: 9000 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('parses a streamed response, dropping text before a fallback', async () => {
    const text = JSON.stringify(page2);
    const progress = vi.fn();
    const fetchImpl = vi.fn(async () =>
      sse([
        { type: 'message_start', message: { model: 'claude-opus-5-5', usage: { input_tokens: 100, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"page": {"bro' } },
        { type: 'content_block_start', index: 1, content_block: { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } } },
        { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: text.slice(0, 40) } },
        { type: 'ping' },
        { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: text.slice(40) } },
        { type: 'content_block_stop', index: 2 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1234 } },
        { type: 'message_stop' },
      ]),
    );
    const res = await readPage({ apiKey: 'k', imageBase64: 'A', fetchImpl, onProgress: progress });
    expect(res.reading.measures).toHaveLength(3);
    expect(res.usage.outputTokens).toBe(1234);
    expect(progress).toHaveBeenCalled();
  });

  it.each([
    [401, 'authentication_error', 'auth', /API key was rejected/],
    [429, 'rate_limit_error', 'rate_limit', /Too many requests/],
    [529, 'overloaded_error', 'overloaded', /overloaded/],
    [400, 'invalid_request_error', 'bad_request', /rejected \(400\).*bad image/],
  ])('turns HTTP %i into a readable error', async (status, type, kind, msg) => {
    const fetchImpl = vi.fn(async () => errorResponse(status, type, 'bad image'));
    const err = await readPage({ apiKey: 'k', imageBase64: 'A', fetchImpl, retries: 0 }).catch((e) => e);
    expect(err).toBeInstanceOf(PhotoReadError);
    expect(err.kind).toBe(kind);
    expect(err.message).toMatch(msg);
  });

  it('retries overloaded and rate-limited requests', async () => {
    const sleep = vi.fn(async () => {});
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(529, 'overloaded_error', 'Overloaded'))
      .mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'retry-after': '3' } }))
      .mockResolvedValueOnce(okJson(JSON.stringify(page1)));
    const res = await readPage({ apiKey: 'k', imageBase64: 'A', fetchImpl, sleep });
    expect(res.reading.measures).toHaveLength(3);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenLastCalledWith(3000);
  });

  it('reports an overloaded error inside the stream', async () => {
    const fetchImpl = vi.fn(async () => sse([{ type: 'message_start', message: { usage: {} } }, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]));
    const err = await readPage({ apiKey: 'k', imageBase64: 'A', fetchImpl, retries: 0 }).catch((e) => e);
    expect(err.kind).toBe('overloaded');
  });

  it('reports malformed output, refusals, truncation and network failures', async () => {
    const run = (res: () => Response | Promise<Response>) =>
      readPage({ apiKey: 'k', imageBase64: 'A', fetchImpl: vi.fn(async () => res()), retries: 0 }).then(
        () => {
          throw new Error('expected a failure');
        },
        (e) => e as PhotoReadError,
      );
    const bad = await run(() => okJson('{"page": {"keySignatureFifths": 0}, "measures": []}'));
    expect(bad.kind).toBe('malformed');
    expect(bad.message).toMatch(/couldn't be used as sheet music/);
    expect((await run(() => okJson('not json at all'))).message).toMatch(/not valid JSON/);
    expect((await run(() => okJson('', 'refusal'))).kind).toBe('refusal');
    expect((await run(() => okJson('{"page":', 'max_tokens'))).kind).toBe('truncated');
    const net = await run(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(net.kind).toBe('network');
    expect((await readPage({ apiKey: ' ', imageBase64: 'A' }).catch((e) => e)).kind).toBe('auth');
  });

  it('maps statuses without a body', () => {
    expect(errorForStatus(500).kind).toBe('server');
    expect(errorForStatus(413).message).toMatch(/too large/);
  });
});

describe('accuracy harness', () => {
  const ref = songFromText({ timeSig: [4, 4], right: 'E4:1 E4:1 F4:1 G4:1 | C4+E4+G4:2 r:2', left: 'C3:4 | C3:4' });

  it('scores a perfect transcription', () => {
    const r = compareToReference(ref, ref);
    expect(r.noteAccuracy).toBe(1);
    expect(r.perMeasure).toHaveLength(2);
    expect(r.missing + r.extra + r.pitchErrors + r.rhythmErrors).toBe(0);
  });

  it('classifies pitch, rhythm, missing and extra errors', () => {
    const pred = songFromText({ timeSig: [4, 4], right: 'E4:1 E4:1 F#4:1 G4:1 | C4+E4:2 r:1 A5:1', left: 'C3:2 r:2 | C3:4' });
    const r = compareToReference(pred, ref);
    expect(r.pitchErrors).toBe(1); // F4 -> F#4
    expect(r.rhythmErrors).toBe(1); // C3 whole -> half
    expect(r.missing).toBe(1); // G4 in chord
    expect(r.extra).toBe(1); // A5
    expect(r.correct).toBe(ref.notes.length - 3);
    expect(r.noteAccuracy).toBeCloseTo((ref.notes.length - 3) / ref.notes.length);
    expect(r.perMeasure[1]).toMatchObject({ measure: 2, missing: 1, extra: 1, pitchErrors: 0 });
  });

  it('round-trips page JSON through the Song converter', () => {
    const reading: PageReading = {
      page: { keySignatureFifths: 0, mode: 'major', timeSignature: [4, 4] },
      measures: [
        { number: 1, staves: { right: [n('E4'), n('E4'), n('F4'), n('G4')], left: [n('C3', 'whole')] } },
        { number: 2, staves: { right: [c(['C4', 'E4', 'G4'], 'half'), r('half')], left: [n('C3', 'whole')] } },
      ],
    };
    const report = compareToReference(scoreToSong(stitchPages([reading])), ref);
    expect(report.noteAccuracy).toBe(1);
    expect(report.extra).toBe(0);
  });
});
