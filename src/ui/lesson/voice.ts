// Plays the coach's recorded sentences one after the other through Web Audio. Unlike the browser's own
// speech, this sounds the same everywhere and only needs one tap on the page to be allowed on an iPad.
import { phraseClips, phraseText } from '../../lesson/speech';
import type { Phrase } from '../../lesson/types';
import { getAudioContext } from '../practice/metronome';

const clips = new Map<string, Promise<AudioBuffer | undefined>>();

function load(ctx: AudioContext, name: string): Promise<AudioBuffer | undefined> {
  let c = clips.get(name);
  if (!c) {
    c = fetch(`${import.meta.env.BASE_URL}voice/${name}.mp3`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${r.status}`))))
      .then((b) => ctx.decodeAudioData(b))
      .catch((e) => {
        console.warn(`Voice line "${name}" is not available`, e);
        clips.delete(name); // try again next time (e.g. the Wi-Fi was gone for a moment)
        return undefined;
      });
    clips.set(name, c);
  }
  return c;
}

/** Fetch lines ahead of time, a few at once. */
export async function preloadVoice(names: string[]): Promise<void> {
  const ctx = getAudioContext();
  if (!ctx) return;
  const queue = [...new Set(names)];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let n; (n = queue.shift()); ) await load(ctx, n);
  }));
}

/** Time to read a sentence that cannot be heard. */
const readingMs = (phrases: Phrase[]) => 700 + 45 * phrases.map(phraseText).join(' ').length;
/** A slow connection must not hold the lesson up. */
const LOAD_LIMIT_MS = 2500;

export function speak(phrases: Phrase[], voiceOn: boolean, done: () => void): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sources: AudioBufferSourceNode[] = [];
  const finishIn = (ms: number) => {
    timer = setTimeout(() => !stopped && done(), ms);
  };
  const ctx = voiceOn && phrases.length ? getAudioContext() : undefined;
  if (!phrases.length) finishIn(0);
  else if (!ctx) finishIn(readingMs(phrases));
  else void (async () => {
    const wanted = phrases.map(phraseClips);
    const limit = new Promise<undefined>((r) => setTimeout(r, LOAD_LIMIT_MS));
    const loaded = await Promise.all(wanted.map((names) => Promise.all(names.map((n) => Promise.race([load(ctx, n), limit])))));
    if (stopped) return;
    if (ctx.state !== 'running' || !loaded.flat().some(Boolean)) return finishIn(readingMs(phrases));
    let at = ctx.currentTime + 0.05;
    for (const sentence of loaded) {
      for (const buffer of sentence) {
        if (!buffer) continue;
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        src.start(at);
        sources.push(src);
        at += buffer.duration + 0.02;
      }
      if (sentence.some(Boolean)) at += 0.18;
    }
    finishIn((at - ctx.currentTime) * 1000);
  })();
  return () => {
    stopped = true;
    clearTimeout(timer);
    for (const s of sources) {
      try {
        s.stop();
      } catch {
        // already over
      }
    }
  };
}
