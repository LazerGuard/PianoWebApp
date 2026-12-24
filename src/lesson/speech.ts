// What the coach says. Every sentence is recorded ahead of time (public/voice, made by scripts/voice), so it
// sounds the same in every browser, also on an iPad. Numbers are clips of their own: "Bars 5" + "to 8".
import type { Phrase, PhraseId } from './types';

export const LINES: Record<PhraseId, string> = {
  welcome: "Show me what you can do already.",
  'welcome-back': "Welcome back.",
  keys: 'Tap the lowest key on the piano once to hear it, twice to make it easier, or three times to move on.',
  'right-notes': 'Right hand, your own pace.',
  'left-notes': 'Left hand, your own pace.',
  'both-notes': 'Both hands, your own pace.',
  'right-tempo': 'Right hand, with the metronome.',
  'left-tempo': 'Left hand, with the metronome.',
  'both-tempo': 'Both hands, with the metronome.',
  bars: '',
  twice: 'Twice in a row, without a stop.',
  'and-again': 'And again!',
  good: 'Good.',
  great: 'Very nice.',
  faster: "A little faster.",
  again: 'Once more.',
  almost: 'Almost there.',
  slower: 'A little slower.',
  'own-pace': "Without the metronome.",
  shaky: "Let's fix one spot.",
  'shaky-right': "One spot, in the right hand.",
  'shaky-left': "One spot, in the left hand.",
  smaller: "A smaller piece.",
  'one-hand': "One hand at a time.",
  listen: 'Listen, or press any key to play.',
  'your-turn': 'Now you.',
  'back-together': 'Good. Both hands together.',
  'back-to-section': "Back to the whole part.",
  later: "We'll come back to that.",
  'next-part': 'Next part.',
  join: "Join the last two parts.",
  review: "Back to an earlier part.",
  whole: 'Now the whole piece.',
  'whole-again': 'The whole piece again.',
  'know-it': "You know this one. Play the whole piece.",
  finished: 'Wonderful. You can play the whole piece at full speed. Play it again whenever you like.',
  'both-already': 'You have both hands already.',
  waiting: "I'm ready when you are. Just play the first note.",
  'press-key': "Press any key when you're ready.",
  'waiting-count': "I'm ready when you are. Press any key, and I count you in.",
  break: 'Twenty minutes done. A good time for a short break.',
  skip: "Moving on.",
  stopped: "Good start. Let's learn how it goes on from there.",
};

export const MAX_SPOKEN_BAR = 120;

/** Text for the screen. */
export function phraseText(p: Phrase): string {
  if (p.id === 'bars') return p.bars ? (p.bars[0] === p.bars[1] ? `Bar ${p.bars[0]}.` : `Bars ${p.bars[0]} to ${p.bars[1]}.`) : '';
  return LINES[p.id];
}

/** Names of the recorded clips, in order. Bars without a recording are left out: they are marked in the music anyway. */
export function phraseClips(p: Phrase): string[] {
  if (p.id !== 'bars') return [p.id];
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
  return out;
}
