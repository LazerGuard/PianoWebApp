import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { PianoDb } from '../core/db';
import { songFromText } from '../core/music';
import { synthPerformance } from '../core/testing/synth';
import type { MatchRecord, SessionSettings } from '../core/types';
import { createMainThreadMatcherClient } from './client';
import { createSessionRecorder, recoverSessions, saveSession } from './session';

describe('session recording', () => {
  it('records played notes, pedal and matches through the client, and saves', async () => {
    const song = songFromText({ bpm: 120, right: 'C4:1 D4:1 E4:1 F4:1' });
    const settings: SessionSettings = { mode: 'playalong', hands: 'both', tempoPct: 100 };
    const rec = createSessionRecorder(song.id, settings);
    const updates: MatchRecord[] = [];
    const client = createMainThreadMatcherClient(song, settings, undefined, (r) => {
      updates.push(...r);
      rec.addMatches(r);
    });
    client.start(1000);
    rec.addPedal({ ms: 900, down: true });
    for (const p of synthPerformance(song, { startMs: 1000 })) {
      client.tick(p.onMs);
      const idx = rec.addNoteOn({ pitch: p.pitch, velocity: p.velocity, onMs: p.onMs });
      client.note({ pitch: p.pitch, velocity: p.velocity, onMs: p.onMs });
      rec.addNoteOff(p.pitch, p.offMs!);
      expect(updates[updates.length - 1].playedIndex).toBe(idx);
    }
    client.tick(5000);
    const s = rec.finish();
    expect(s.played).toHaveLength(4);
    expect(s.played.every((p) => p.offMs! > p.onMs)).toBe(true);
    expect(s.matches.map((m) => m.result)).toEqual(['correct', 'correct', 'correct', 'correct']);
    expect(s.endedAt).toBeTruthy();
    const db = new PianoDb('session-test');
    await saveSession(s, db);
    expect((await db.sessions.get(s.id))?.matches).toHaveLength(4);
    expect((await client.getResults()).accuracy).toBe(1);
  });

  it('recovers a session whose save was cut off by closing the page', async () => {
    const store = new Map<string, string>();
    const fake = new Proxy({}, {
      ownKeys: () => [...store.keys()],
      getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
      get: (_t, k) => ({
        setItem: (a: string, b: string) => store.set(a, b),
        getItem: (a: string) => store.get(a) ?? null,
        removeItem: (a: string) => store.delete(a),
      })[k as 'getItem'],
    });
    vi.stubGlobal('localStorage', fake);
    const db = new PianoDb('session-recover');
    const s = createSessionRecorder('x', { mode: 'free', hands: 'both', tempoPct: 100 }).finish();
    const closed = { sessions: { put: () => new Promise(() => undefined) } } as unknown as PianoDb;
    void saveSession(s, closed); // never finishes
    expect(store.size).toBe(1);
    expect((await recoverSessions(db)).map((x) => x.id)).toEqual([s.id]);
    expect(await db.sessions.get(s.id)).toBeTruthy();
    expect(store.size).toBe(0);
    await saveSession(s, db);
    expect(store.size).toBe(0); // a normal save leaves nothing behind
    vi.unstubAllGlobals();
  });
});
