// Session recording: collects played notes, pedal and matches, then saves to db.sessions.
import { db as defaultDb, newId, type PianoDb } from '../core/db';
import { addRecords } from './matcher';
import type { MatchRecord, PedalEvent, PlayedNote, Session, SessionSettings } from '../core/types';

export type SessionRecorder = {
  /** Append a note-on; returns its index in Session.played (same order as sent to the matcher). */
  addNoteOn(n: PlayedNote): number;
  addNoteOff(pitch: number, ms: number): void;
  addPedal(e: PedalEvent): void;
  addMatches(records: MatchRecord[]): void;
  readonly session: Session;
  /** Stamps endedAt and returns the finished Session (a copy). */
  finish(endedAt?: Date): Session;
};

export function createSessionRecorder(songId: string | undefined, settings: SessionSettings, startedAt = new Date()): SessionRecorder {
  const session: Session = { id: newId('s-'), songId, startedAt: startedAt.toISOString(), played: [], pedal: [], matches: [], settings: { ...settings } };
  return {
    addNoteOn(n) {
      session.played.push({ ...n });
      return session.played.length - 1;
    },
    addNoteOff(pitch, ms) {
      for (let i = session.played.length - 1; i >= 0; i--) {
        const p = session.played[i];
        if (p.pitch === pitch && p.offMs === undefined) {
          p.offMs = Math.max(p.onMs, ms);
          return;
        }
      }
    },
    addPedal(e) {
      session.pedal!.push(e);
    },
    addMatches(records) {
      addRecords(session.matches, records);
    },
    get session() {
      return session;
    },
    finish(endedAt = new Date()) {
      session.endedAt = endedAt.toISOString();
      return structuredClone(session);
    },
  };
}

const UNSAVED_KEY = 'piano-practice-unsaved:';

/**
 * Save a session. A page that is being closed or reloaded may not finish the database write, so a copy is
 * first put in local storage (synchronously) and removed once the write is done; see recoverSessions.
 */
export async function saveSession(s: Session, d: PianoDb = defaultDb): Promise<Session> {
  const storage = typeof localStorage === 'undefined' ? undefined : localStorage;
  try {
    storage?.setItem(UNSAVED_KEY + s.id, JSON.stringify(s));
  } catch {
    // storage full or blocked: the normal save below still runs
  }
  await d.sessions.put(s);
  storage?.removeItem(UNSAVED_KEY + s.id);
  return s;
}

/** Sessions whose save was cut off by closing the page: writes them to the database and returns them, oldest first. */
export async function recoverSessions(d: PianoDb = defaultDb): Promise<Session[]> {
  if (typeof localStorage === 'undefined') return [];
  const out: Session[] = [];
  for (const key of Object.keys(localStorage).filter((k) => k.startsWith(UNSAVED_KEY))) {
    try {
      const s = JSON.parse(localStorage.getItem(key) ?? '') as Session;
      await d.sessions.put(s);
      out.push(s);
    } catch (e) {
      console.warn('Could not recover a practice session', e);
    }
    localStorage.removeItem(key);
  }
  return out.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}
