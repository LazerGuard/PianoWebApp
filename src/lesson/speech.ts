// What the coach says. Every sentence is recorded ahead of time (public/voice, made by scripts/voice), so it
// sounds the same in every browser, also on an iPad. Numbers are clips of their own: "Bars 5" + "to 8".
import type { Phrase, PhraseId } from './types';

export const LINES: Record<PhraseId, string> = {
  welcome: "Let's learn this piece. First, show me what you can do already.",
  'welcome-back': "Welcome back. Let's see what you remember.",
  keys: 'Tap the lowest key on the piano once to hear it, twice to make it easier, or three times to move on.',
  'right-notes': 'Right hand only, at your own pace.',
  'left-notes': 'Left hand only, at your own pace.',
  'both-notes': 'Both hands, at your own pace.',
  'right-tempo': 'Right hand, with the metronome.',
  'left-tempo': 'Left hand, with the metronome.',
  'both-tempo': 'Both hands, with the metronome.',
  bars: '',
  bpm: '',
  twice: 'Twice in a row.',
  good: 'Good.',
  great: 'Very nice.',
  faster: "Now let's go a little faster.",
  again: 'Once more.',
  almost: 'Almost there.',
  slower: "Let's slow it down.",
  'own-pace': "Let's leave the metronome out for now.",
  shaky: "That was a little shaky in one place. Let's work on just that.",
  'shaky-right': "The right hand was a little shaky in one place. Let's work on just that.",
  'shaky-left': "The left hand was a little shaky in one place. Let's work on just that.",
  smaller: "Let's take a smaller piece of it.",
  'one-hand': "Let's try one hand at a time.",
  listen: 'Listen to how it goes.',
  'your-turn': 'Now you.',
  'back-together': 'Good. Now put both hands together.',
  'back-to-section': "Now let's put that back into the whole part.",
  later: "We'll come back to that later.",
  'next-part': 'On to the next part.',
  join: "Let's join the last two parts.",
  review: "Let's go back to an earlier part, to keep it fresh.",
  whole: 'You have been through every part. Now play the whole piece.',
  'whole-again': 'Now the whole piece again.',
  'know-it': "You already know this. Let's play the whole piece.",
  finished: 'Wonderful. You can play the whole piece at full speed. Play it again whenever you like.',
  waiting: "I'm ready when you are. Just play the first note.",
  break: 'You have been working for twenty minutes. This is a good time for a short break.',
  skip: "All right, let's move on.",
  stopped: "Good start. Let's learn how it goes on from there.",
};

export const MAX_SPOKEN_BAR = 120;
export const SPOKEN_BPM: [number, number] = [30, 180];

/** Text for the screen. */
export function phraseText(p: Phrase): string {
  if (p.id === 'bpm') return `${p.bpm} beats per minute.`;
  if (p.id === 'bars') return p.bars ? (p.bars[0] === p.bars[1] ? `Bar ${p.bars[0]}.` : `Bars ${p.bars[0]} to ${p.bars[1]}.`) : '';
  return LINES[p.id];
}

/** Names of the recorded clips, in order. Bars without a recording are left out: they are marked in the music anyway. */
export function phraseClips(p: Phrase): string[] {
  if (p.id !== 'bars') {
    const beat = p.bpm !== undefined && p.bpm >= SPOKEN_BPM[0] && p.bpm <= SPOKEN_BPM[1] ? [`bpm-${p.bpm}`] : [];
    return p.id === 'bpm' ? beat : [p.id, ...beat];
  }
  const [a, b] = p.bars ?? [0, 0];
  if (a < 1 || b > MAX_SPOKEN_BAR) return [];
  return a === b ? [`bar-${a}`] : [`bars-${a}`, `to-${b}`];
}

/** Every clip with its text: the script that records them reads this list. */
export function allClips(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, text] of Object.entries(LINES)) if (text) out[id] = text;
  for (let i = 1; i <= MAX_SPOKEN_BAR; i++) {
    out[`bar-${i}`] = `Bar ${i}.`;
    out[`bars-${i}`] = `Bars ${i}`;
    out[`to-${i}`] = `to ${i}.`;
  }
  for (let i = SPOKEN_BPM[0]; i <= SPOKEN_BPM[1]; i++) out[`bpm-${i}`] = `${i} beats per minute.`;
  return out;
}
