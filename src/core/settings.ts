// Small settings kept in localStorage.
/** Read from the sheet music, the falling notes (piano roll), or both. */
export type ReadFrom = 'sheet' | 'roll' | 'both';

export type AppSettings = {
  midiInputId?: string;
  midiInputName?: string;
  latencyMs: number; // subtracted from every note-on time
  anthropicApiKey?: string;
  aiCoaching: boolean;
  timingWindowScale: number; // 1 = default windows, >1 looser
  keyboardFallback?: boolean; // computer-keyboard input on (default true)
  readFrom: ReadFrom; // what the Practise page shows
  libraryNotes?: boolean; // the songs in the library show their notation (default true)
  sheetZoom: number; // size of the sheet music, 1 = 100 %
  coachVoice: boolean; // the lesson coach speaks
  coachKey?: number; // MIDI pitch of the key that gives the lesson coach commands (default: the lowest key)
  coachKeyExplained?: boolean;
  autoOpenDetected?: boolean; // open a confidently recognised song automatically (default true)
};

const KEY = 'piano-practice-settings';
const DEFAULTS: AppSettings = { latencyMs: 0, aiCoaching: false, timingWindowScale: 1, readFrom: 'sheet', sheetZoom: 1.05, coachVoice: true };

export function loadSettings(): AppSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...loadSettings(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}
