// The fixed transcription prompt and the JSON schema Claude's answer must follow.
// Structured outputs (output_config.format) guarantee the answer parses against PAGE_SCHEMA;
// parsePageReading() still validates it, because a refused or truncated answer may not match.

export const PROMPT_VERSION = 1;

export const SYSTEM_PROMPT = `You are an expert music engraver transcribing one photographed page of printed piano sheet music into structured JSON. Your transcription will be turned into a playable score that a piano student practises from, so exact pitches and rhythms matter more than anything else. A wrong note that looks confident is worse than a note you flag as uncertain.

How to read the page:
- The page shows grand staves: the upper staff is the right hand ("right"), the lower staff is the left hand ("left"). Read every system on the page from top to bottom, and each system left to right, one measure (bar) at a time.
- Number measures in the order they appear on this page, starting at the printed measure number of the first bar if one is printed, otherwise at 1. A pickup (anacrusis) bar is a measure of its own.
- Clefs: track the clef of each staff separately and apply clef changes from the point where they occur, including mid-measure and at the start of a system. The left hand often switches to treble clef and the right hand sometimes to bass clef. Ottava lines (8va, 8vb) shift the written notes by an octave: output the sounding pitch.
- Key signature: read it at the start of the page (and at any change). Apply it to every note of the affected letter names in every octave.
- Accidentals: an accidental applies to that note and to later notes on the same staff line or space in the same octave until the barline. Naturals cancel the key signature for the rest of the bar. A tie across the barline carries the accidental to the tied note only. Output pitches with everything applied, as scientific pitch names: letter, then "#", "##", "b" or "bb" when the sounding note needs it, then the octave number, where middle C is C4. Examples: "F#4", "Bb2", "C5", "E#4" (not F4) when the score spells E sharp. Spell the note as printed (with the key signature and accidentals applied), not enharmonically respelled.
- Rhythm: duration is the printed note value ("whole", "half", "quarter", "eighth", "16th", "32nd") with "dots" 0, 1 or 2. For triplets and other tuplets give tuplet {"actual": 3, "normal": 2} on every note of the group (actual notes in the time of normal). Rests are events with kind "rest" and no pitches. A whole-measure rest is a single "whole" rest, whatever the time signature.
- Chords: notes on one stem (struck together, same duration) are one event with kind "chord" and all pitches listed from low to high. A single note is kind "note" with one pitch.
- Voices: when a staff has two independent rhythmic layers (stems up and stems down with different rhythms), give each event a "voice" number, 1 for the upper layer and 2 for the lower layer, and list all events of voice 1 in time order followed by all events of voice 2 in time order. Each voice must fill the measure on its own; use rests (including printed or implied hidden rests) to fill gaps. If a staff has only one layer, omit "voice".
- Ties: set "tieStart": true on a note or chord that is tied to the next note of the same pitch (including across a barline). Do not set it for slurs.
- Fingering: if finger numbers (1-5) are printed above or below a note, give "fingering" with one number per pitch in the same order as "pitches". Omit it otherwise.
- Ignore grace notes, ornaments, dynamics, pedal marks, lyrics and chord symbols. Expand nothing: transcribe repeats as written, once.
- Each staff of each measure must contain events whose durations add up to the time signature (a pickup bar may be shorter). Before you finish a measure, count it. If it does not add up, re-read it.

Header ("page"):
- keySignatureFifths: the key signature at the start of the page, as the number of sharps (positive) or flats (negative), e.g. 0 for none, 2 for two sharps, -3 for three flats.
- mode: "major" or "minor" (judge from the first and last chords and the key signature; default "major").
- timeSignature: [beats, beatType], e.g. [3, 4]; common time is [4, 4], cut time is [2, 2].
- tempoText / tempoBpm: the printed tempo word (e.g. "Allegretto") and the metronome mark in quarter notes per minute if printed. Omit what is not printed.
- title / composer: only if printed on this page.

Per measure:
- "number", and "staves" with "right" and "left" event lists. Never leave a staff empty: a bar with nothing played in one hand is a whole rest.
- "timeSignature" or "keySignatureFifths" only on a measure where it changes.
- "uncertain": true, with a short "uncertainReason", when any part of the measure was hard to read (blurred, cut off, shadowed, dense ledger lines, ambiguous accidental, guessed rhythm). Still give your best reading.

If part of the page is not music (text, a cut-off system at the edge), skip it; if a system is cut off, transcribe what is visible and mark those measures uncertain. Output only the JSON object.`;

export function userInstruction(pageNumber: number, pageCount: number, previous?: { keySignatureFifths: number; timeSignature: [number, number]; nextMeasureNumber: number }): string {
  let text = `This is page ${pageNumber} of ${pageCount}. Transcribe every measure on it, measure by measure, both staves.`;
  if (previous) {
    text += ` The previous page ended in key signature ${previous.keySignatureFifths} (fifths) and time signature ${previous.timeSignature[0]}/${previous.timeSignature[1]}; the key and time signature usually carry over unless a new one is printed. Its last measure would be followed by measure ${previous.nextMeasureNumber}.`;
  }
  return text;
}

const EVENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: ['note', 'chord', 'rest'] },
    pitches: { type: 'array', items: { type: 'string' }, description: 'Scientific pitch names with key signature and accidentals applied, e.g. "F#4". Omit for rests.' },
    duration: { type: 'string', enum: ['whole', 'half', 'quarter', 'eighth', '16th', '32nd'] },
    dots: { type: 'integer', enum: [0, 1, 2] },
    tuplet: {
      type: 'object',
      additionalProperties: false,
      properties: { actual: { type: 'integer' }, normal: { type: 'integer' } },
      required: ['actual', 'normal'],
    },
    tieStart: { type: 'boolean' },
    voice: { type: 'integer' },
    fingering: { type: 'array', items: { type: 'integer' } },
  },
  required: ['kind', 'duration', 'dots'],
} as const;

export const PAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    page: {
      type: 'object',
      additionalProperties: false,
      properties: {
        keySignatureFifths: { type: 'integer' },
        mode: { type: 'string', enum: ['major', 'minor'] },
        timeSignature: { type: 'array', items: { type: 'integer' }, description: '[beats, beatType]' },
        tempoText: { type: 'string' },
        tempoBpm: { type: 'number' },
        title: { type: 'string' },
        composer: { type: 'string' },
      },
      required: ['keySignatureFifths', 'mode', 'timeSignature'],
    },
    measures: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          number: { type: 'integer' },
          timeSignature: { type: 'array', items: { type: 'integer' } },
          keySignatureFifths: { type: 'integer' },
          uncertain: { type: 'boolean' },
          uncertainReason: { type: 'string' },
          staves: {
            type: 'object',
            additionalProperties: false,
            properties: {
              right: { type: 'array', items: EVENT_SCHEMA },
              left: { type: 'array', items: EVENT_SCHEMA },
            },
            required: ['right', 'left'],
          },
        },
        required: ['number', 'staves'],
      },
    },
  },
  required: ['page', 'measures'],
} as const;
