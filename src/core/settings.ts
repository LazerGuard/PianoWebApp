// Small settings kept in localStorage.
export type AppSettings = {
  midiInputId?: string;
  midiInputName?: string;
  latencyMs: number; // subtracted from every note-on time
  anthropicApiKey?: string;
  aiCoaching: boolean;
  timingWindowScale: number; // 1 = default windows, >1 looser
  keyboardFallback?: boolean; // computer-keyboard input on (default true)
  autoOpenDetected?: boolean; // open a confidently recognised song automatically (default true)
};

const KEY = 'piano-practice-settings';
const DEFAULTS: AppSettings = { latencyMs: 0, aiCoaching: false, timingWindowScale: 1 };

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
