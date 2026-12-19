import type { MidiSnapshot } from '../../midi/midiInput';

/** One-line MIDI status for the top bar and the settings page. */
export function midiStatus(m: MidiSnapshot): { tone: 'ok' | 'idle' | 'warn'; text: string; title?: string } {
  const kb = m.keyboardEnabled ? ' – computer keyboard active' : '';
  if (m.status === 'unsupported') return { tone: 'warn', text: `No Web MIDI in this browser${kb}`, title: m.error };
  if (m.status === 'denied' || m.status === 'error') return { tone: 'warn', text: `MIDI unavailable${kb}`, title: m.error };
  if (m.status === 'idle') return { tone: 'idle', text: `Piano not connected${kb}` };
  if (m.status === 'pending') return { tone: 'idle', text: 'Waiting for MIDI permission…' };
  if (m.connected) return { tone: 'ok', text: m.selectedName ?? 'Piano connected' };
  return { tone: 'idle', text: `No piano connected${kb}`, title: m.deviceHint };
}

/** Whether to offer a Connect piano button (access not requested yet, or it failed). */
export const canConnect = (m: MidiSnapshot) => m.status === 'idle' || m.status === 'denied' || m.status === 'error';

/** Offer Reconnect when access was granted but the piano is not live. */
export const canReconnect = (m: MidiSnapshot) => m.status === 'ready' && !m.connected;
