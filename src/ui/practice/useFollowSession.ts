// Follow mode on the practice screen: no Start button. The first note starts a session, the follower
// tracks the player's position and scores each bar once it is left, and the session is saved after
// SESSION_END_MS of silence (or when the song, the hands or the mode change, or the screen closes).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HandsSetting, MatchResultKind, Session, Song } from '../../core/types';
import { createFollower, followTotals, positionAtBar, recordsOf, SESSION_END_MS, withoutAbsentHand, type BarPass, type Follower, type FollowPosition } from '../../matcher/follow';
import { createSessionRecorder, saveSession, type SessionRecorder } from '../../matcher/session';
import type { InputEvent } from '../../midi/events';
import { carriedAwaySince } from './carryOver';

/** After the last chord of the piece there is nothing to wait for: save sooner. */
const PIECE_END_MS = 4000;

type Live = { follower: Follower; recorder: SessionRecorder };

export type FollowSession = {
  /** Feed every input event while follow mode is on. */
  input(e: InputEvent): void;
  /** Bar passes shown (since the last "Clear marks"), oldest first. */
  passes: BarPass[];
  /** Latest judgement of every score note (latest pass of each bar wins). */
  noteStatus: Record<string, MatchResultKind>;
  /** Changes when colours must be wiped before repainting (cleared, or a provisional bar moved). */
  colourEpoch: number;
  position?: FollowPosition;
  totals: ReturnType<typeof followTotals>;
  /** The hand(s) being scored: one hand when the other one is not playing at all. */
  scoredHands: HandsSetting;
  /** A session is being recorded. */
  active: boolean;
  clearMarks(): void;
  /** Go on from this bar: the next notes are looked for there. */
  goTo(measure: number): void;
  /** Save the running session now. */
  end(): Promise<void>;
};

export function useFollowSession(
  song: Song,
  hands: HandsSetting,
  enabled: boolean,
  onSaved: (s: Session, summary: string) => void,
  onError: (msg: string) => void,
): FollowSession {
  const liveRef = useRef<Live | null>(null);
  // The bar the player chose; kept for the next session when nothing has been played since (used: something has).
  const goalRef = useRef<{ measure: number; used: boolean } | undefined>(undefined);
  const lastNoteAt = useRef(0); // performance.now() of the last note
  const [history, setHistory] = useState<BarPass[]>([]); // final passes of ended sessions
  const [current, setCurrent] = useState<BarPass[]>([]);
  const [position, setPosition] = useState<FollowPosition>();
  const [active, setActive] = useState(false);
  const [clearedAt, setClearedAt] = useState(-Infinity);
  const onSavedRef = useRef(onSaved);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onSavedRef.current = onSaved;
    onErrorRef.current = onError;
  });

  const handOf = useMemo(() => {
    const m = new Map(song.notes.map((n) => [n.id, n.hand]));
    return (id: string) => m.get(id);
  }, [song]);

  const end = useCallback(async () => {
    const live = liveRef.current;
    if (!live) return;
    liveRef.current = null;
    if (goalRef.current?.used) goalRef.current = undefined;
    setActive(false);
    const st = live.follower.finish();
    // what was played since another song was recognised belongs to that song
    const cut = carriedAwaySince(song.id) ?? Infinity;
    const all = st.passes.filter((p) => p.final && p.startMs < cut);
    setHistory((h) => [...h, ...all]);
    setCurrent([]);
    const { passes: finals, hands: played } = hands === 'both' ? withoutAbsentHand(all, handOf) : { passes: all, hands };
    const records = recordsOf(finals);
    if (!records.length) return; // nothing was scored (e.g. a few stray notes)
    const session = live.recorder.finish();
    session.matches = records;
    session.settings.hands = played;
    session.played = session.played.filter((n) => n.onMs < cut);
    const jumps = live.follower.jumps();
    if (jumps.length) session.jumps = jumps;
    const bpm = live.follower.tempoBpm();
    if (bpm) session.settings.tempoPct = Math.max(10, Math.min(100, Math.round((100 * bpm) / song.tempoBpm)));
    try {
      await saveSession(session);
      const t = followTotals(finals);
      const acc = t.accuracy === undefined ? '' : `, ${Math.round(t.accuracy * 100)}% accuracy`;
      onSavedRef.current(session, `Follow session saved: ${finals.length} bar${finals.length === 1 ? '' : 's'} scored${acc}${bpm ? `, about ${Math.round(bpm)} bpm` : ''}.`);
    } catch (err) {
      onErrorRef.current(`Could not save the session: ${(err as Error)?.message ?? err}`);
    }
  }, [song, hands, handOf]);
  const endRef = useRef(end);
  useEffect(() => {
    endRef.current = end;
  }, [end]);

  const input = useCallback(
    (e: InputEvent) => {
      let live = liveRef.current;
      if (e.type === 'noteon') {
        if (!live) {
          const recorder = createSessionRecorder(song.id, { mode: 'free', hands, tempoPct: 100 });
          live = { follower: createFollower(song, { hands }), recorder };
          liveRef.current = live;
          if (goalRef.current) live.follower.goTo(goalRef.current.measure);
          setActive(true);
        }
        if (goalRef.current) goalRef.current.used = true;
        const idx = live.recorder.addNoteOn(e.note);
        lastNoteAt.current = performance.now();
        const st = live.follower.onNote(e.note, idx);
        setCurrent(st.passes);
        setPosition(st.position);
      } else if (e.type === 'noteoff') {
        live?.recorder.addNoteOff(e.pitch, e.ms);
      } else if (e.type === 'pedal') {
        live?.recorder.addPedal({ ms: e.ms, down: e.down });
      }
    },
    [song, hands],
  );

  const goTo = useCallback((measure: number) => {
    const target = positionAtBar(song, hands, measure);
    if (!target) return;
    goalRef.current = { measure, used: false };
    const live = liveRef.current;
    if (live) setCurrent(live.follower.goTo(measure).passes);
    setPosition(target);
  }, [song, hands]);

  // Close bars after a silence, end the session after a long one.
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      const live = liveRef.current;
      if (!live) return;
      const now = performance.now();
      const before = live.follower.state.version;
      const st = live.follower.tick(now);
      if (st.version !== before) setCurrent(st.passes);
      const atEnd = st.position !== undefined && st.position.nextBeat === undefined;
      if (now - lastNoteAt.current >= (atEnd ? PIECE_END_MS : SESSION_END_MS)) void endRef.current();
    }, 250);
    return () => clearInterval(id);
  }, [active]);

  // Save when the song or the hands change, follow mode is switched off, or the screen closes.
  useEffect(() => () => void endRef.current(), [song, hands, enabled]);

  const { passes, hands: scoredHands } = useMemo(() => {
    const shown = [...history, ...current].filter((p) => p.endMs > clearedAt);
    return hands === 'both' ? withoutAbsentHand(shown, handOf) : { passes: shown, hands };
  }, [history, current, clearedAt, hands, handOf]);

  const noteStatus = useMemo(() => {
    const latest = new Map<number, BarPass>();
    for (const p of passes) {
      const q = latest.get(p.measure);
      if (!q || p.endMs >= q.endMs) latest.set(p.measure, p);
    }
    const out: Record<string, MatchResultKind> = {};
    for (const p of latest.values()) for (const n of p.notes) out[n.scoreNoteId] = n.result;
    return out;
  }, [passes]);

  // Wipe the colours when a note loses its mark (cleared, or a provisional bar was placed elsewhere).
  const [colourEpoch, setColourEpoch] = useState(0);
  const prevStatus = useRef<Record<string, MatchResultKind>>({});
  useEffect(() => {
    const prev = prevStatus.current;
    if (Object.keys(prev).some((id) => !(id in noteStatus))) setColourEpoch((x) => x + 1);
    prevStatus.current = noteStatus;
  }, [noteStatus]);

  const totals = useMemo(() => followTotals(passes), [passes]);
  const clearMarks = useCallback(() => setClearedAt(performance.now()), []);

  return { input, passes, noteStatus, colourEpoch, position, totals, scoredHands, active, clearMarks, goTo, end };
}
