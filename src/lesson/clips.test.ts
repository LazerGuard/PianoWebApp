// The coach's sentences are recorded files: this keeps the texts and the recordings together.
// After changing a text: RECORD=1 npx vitest run src/lesson/clips.test.ts, then scripts/voice/record.py.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { allClips } from './speech';

const LIST = 'scripts/voice/clips.json';

it('every sentence of the coach is recorded with its current text', () => {
  const now = `${JSON.stringify(allClips(), null, 1)}\n`;
  if (process.env.RECORD) writeFileSync(LIST, now);
  expect(readFileSync(LIST, 'utf8')).toBe(now);
  if (!process.env.RECORD) expect(Object.keys(allClips()).filter((c) => !existsSync(`public/voice/${c}.mp3`))).toEqual([]);
});
