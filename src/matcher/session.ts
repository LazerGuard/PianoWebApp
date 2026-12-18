// Session recording: collects played notes, pedal and matches, then saves to db.sessions.
import { db as defaultDb, newId, type PianoDb } from '../core/db';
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
      session.matches.push(...records);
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

export async function saveSession(s: Session, d: PianoDb = defaultDb): Promise<Session> {
  await d.sessions.put(s);
  return s;
}
