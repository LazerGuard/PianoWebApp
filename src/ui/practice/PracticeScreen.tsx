// Practice screen: MIDI device, mode/hands/tempo/loop controls, notation + piano roll, live judgement, session saving.
// Modes: Follow (default: no Start button, the app follows the player and scores each bar afterwards),
// Wait and Play-along. Those start when the player plays the opening chord and end after a silence, so
// hands can stay on the piano; the Start / Stop button does the same by mouse.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isCleanPass, parseCleanRuns } from '../../coach/rules';
import { beatsToMs, msToBeats, pitchName, playableNotes } from '../../core/music';
import { loadSettings, saveSettings } from '../../core/settings';
import type { HandsSetting, MatchRecord, MatchResultKind, PlayedNote, PracticeTask, Session, SessionSettings, Song } from '../../core/types';
import { accuracyOf, countRecords, emptyCounts, type MatchCounts, type MatcherState } from '../../matcher/matcher';
import { createMatcherClient, type MatcherClient } from '../../matcher/client';
import { createSessionRecorder, saveSession, type SessionRecorder } from '../../matcher/session';
import { runCalibration, type CalibrationResult } from '../../midi/calibration';
import type { InputEvent } from '../../midi/events';
import { getMidi, pianoLive, type MidiSnapshot } from '../../midi/midiInput';
import { useMidi } from '../../midi/useMidi';
import { Metronome, getAudioContext } from './metronome';
import { PianoRollView, type RollFrame } from './PianoRollView';
import type { PlayedMark } from './sheetMarks';
import { SheetMusicView } from './SheetMusicView';
import { useFollowSession } from './useFollowSession';
import { takeCarriedNotes } from './carryOver';
import { countInOf, createOpeningDetector, openingPitches, PLAYALONG_IDLE_MAX_MS, PLAYALONG_IDLE_MIN_MS, TEMPO_STEP, trimRun, WAIT_IDLE_MS } from './runHelpers';
import { useWakeLock } from './useWakeLock';
import { PianoCheck } from '../link/PianoCheck';
import { positionAtBar, type BarPass } from '../../matcher/follow';
import './practice.css';

export type PracticeScreenProps = {
  song: Song;
  initialSettings?: Partial<SessionSettings>;
  onSessionSaved?(s: Session): void;
  onNote?(n: PlayedNote): void;
  /** Start with the metronome switched on (e.g. for a task about rushing or dragging). */
  initialMetronome?: boolean;
  /** The coach task being practised: clean repeats are counted, and the run ends by itself when it is done. */
  task?: PracticeTask;
  /** Called when a run starts (true) or stops (false). */
  onRunningChange?(running: boolean): void;
  /** Called with the practice mode whenever it changes (and once on mount). */
  onModeChange?(mode: PracticeMode): void;
};

export type PracticeMode = 'follow' | 'wait' | 'playalong';

/** Music only: kept while the app is open, so it stays on when another song opens by itself. */
let fullPageOn = false;
const ZOOM_MIN = 0.6;
const ZOOM_MAX = 2;
const ZOOM_STEP = 0.15;

type Running = {
  client: MatcherClient;
  recorder: SessionRecorder;
  t0: number;
  bpm: number;
  rangeStartBeat: number;
  passLenMs: number;
  loop: boolean;
  mode: SessionSettings['mode'];
  raf: number;
  finishTimer?: ReturnType<typeof setTimeout>;
  tempoPct: number;
  clickMs: number;
  countInClicks: number;
  lastNoteMs: number; // when the player last played (or the run began)
  judgedPass: number; // latest complete pass whose result was shown
};

type StartOptions = {
  /** The opening chord, already played: the first notes of a Wait run, the signal for the count-in of Play-along. */
  opening?: PlayedNote[];
  tempoPct?: number;
  /** The count-in begins no earlier than this. */
  notBefore?: number;
};
type StopOptions = {
  /** The player had stopped playing. */
  abandoned?: boolean;
  /** Save at once, without waiting for the worker (the page is being closed). */
  immediately?: boolean;
  /** A faster run follows directly: no message. */
  quiet?: boolean;
};
type PassResult = { pass: number; clean: boolean; accuracy: number };

const CLEAN_ACCURACY = 0.95;
/** Notes this long before the first beat of Play-along are not part of the run (they would only count as extras). */
const EARLY_NOTES_MS = 600;
/** Notes over Wi-Fi may arrive this late (with the right time) before a note is called missed. */
const LINK_GRACE_MS = 200;
/** After a finished task, notes do not start another run until the next task had time to load. */
const TASK_DONE_REST_MS = 3000;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function PracticeScreen({ song, initialSettings, onSessionSaved, onNote, initialMetronome, task, onRunningChange, onModeChange }: PracticeScreenProps) {
  const lastBar = song.measures[song.measures.length - 1]?.index ?? 1;
  const firstBar = song.measures[0]?.index ?? 1;
  const [mode, setMode] = useState<PracticeMode>(initialSettings?.mode === 'playalong' ? 'playalong' : initialSettings?.mode === 'wait' ? 'wait' : 'follow');
  const [hands, setHands] = useState<HandsSetting>(initialSettings?.hands ?? 'both');
  const [tempoPct, setTempoPct] = useState(clamp(initialSettings?.tempoPct ?? 100, 40, 100));
  const [loopOn, setLoopOn] = useState(!!initialSettings?.loop);
  const [loopA, setLoopA] = useState(initialSettings?.loop?.[0] ?? 1);
  const [loopB, setLoopB] = useState(initialSettings?.loop?.[1] ?? Math.min(lastBar, 4));
  /** Wait / Play-along without a loop: the bar a run starts from. */
  const [startBar, setStartBar] = useState(firstBar);
  const [showCursor, setShowCursor] = useState(0);
  const [metronomeOn, setMetronomeOn] = useState(!!initialMetronome);
  // Chosen on the Settings page; a song without notation can only be shown as falling notes.
  const [readFrom] = useState(() => loadSettings().readFrom);
  const view = song.musicXml ? readFrom : 'roll';
  const [zoom, setZoomState] = useState(() => loadSettings().sheetZoom);
  const zoomBy = (d: number) => {
    const z = Math.round(clamp(zoom + d, ZOOM_MIN, ZOOM_MAX) * 100) / 100;
    setZoomState(z);
    saveSettings({ sheetZoom: z });
  };
  const [fullPage, setFullPageState] = useState(fullPageOn);
  const setFullPage = (on: boolean) => {
    fullPageOn = on;
    setFullPageState(on);
  };
  const [keyboardOn, setKeyboardOnState] = useState(() => loadSettings().keyboardFallback ?? true);
  const setKeyboardOn = (on: boolean) => {
    setKeyboardOnState(on);
    saveSettings({ keyboardFallback: on });
  };
  const [running, setRunning] = useState(false);
  const [counts, setCounts] = useState<MatchCounts>(emptyCounts());
  const [noteStatus, setNoteStatus] = useState<Record<string, MatchResultKind>>({});
  const [colourEpoch, setColourEpoch] = useState(0);
  const [cursorBeat, setCursorBeat] = useState(() => playableNotes(song)[0]?.onsetBeats ?? 0);
  const [pass, setPass] = useState(0);
  const [measure, setMeasure] = useState(1);
  const [message, setMessage] = useState<string>();
  const [speedUp, setSpeedUp] = useState(task?.rule === 'timing-spread');
  const [passResult, setPassResult] = useState<PassResult>();
  const [cleanRuns, setCleanRuns] = useState(() => parseCleanRuns(task?.target).done);
  const runsNeeded = parseCleanRuns(task?.target).need;
  const [countIn, setCountIn] = useState(0); // beats left before Play-along begins
  const [calib, setCalib] = useState<CalibrationResult | 'running'>();
  const followMode = mode === 'follow';

  // Follow mode: sessions start on the first note and are saved after a silence.
  const onSessionSavedRef = useRef(onSessionSaved);
  useEffect(() => {
    onSessionSavedRef.current = onSessionSaved;
  }, [onSessionSaved]);
  const onFollowSaved = useCallback((s: Session, summary: string) => {
    setMessage(summary);
    onSessionSavedRef.current?.(s);
  }, []);
  const follow = useFollowSession(song, hands, followMode, onFollowSaved, setMessage);
  const followInputRef = useRef(follow.input);
  const modeRef = useRef(mode);
  useEffect(() => {
    followInputRef.current = follow.input;
    modeRef.current = mode;
  });
  const onModeRef = useRef(onModeChange);
  useEffect(() => {
    onModeRef.current = onModeChange;
  }, [onModeChange]);
  useEffect(() => {
    onModeRef.current?.(mode);
  }, [mode]);
  // the piano roll eases towards the player's position
  const followBeatRef = useRef<number | undefined>(undefined);

  const loop = useMemo<[number, number] | undefined>(() => {
    if (!loopOn) return undefined;
    const a = clamp(Math.round(loopA) || 1, 1, lastBar);
    const b = clamp(Math.round(loopB) || a, 1, lastBar);
    return [Math.min(a, b), Math.max(a, b)];
  }, [loopOn, loopA, loopB, lastBar]);
  /** The bars a run goes through, if not the whole piece. */
  const range = useMemo<[number, number] | undefined>(() => loop ?? (startBar > firstBar ? [startBar, lastBar] : undefined), [loop, startBar, firstBar, lastBar]);

  // Live data read by the piano roll every frame (no React re-render per frame).
  const frameRef = useRef<RollFrame>({ beat: cursorBeat, pressed: new Set(), expected: [], noteStatus: {} });
  const pressedRef = useRef(new Set<number>());
  const runRef = useRef<Running | null>(null);
  const metronomeRef = useRef(new Metronome());
  const onNoteRef = useRef(onNote);
  useEffect(() => {
    onNoteRef.current = onNote;
  }, [onNote]);
  const onRunningRef = useRef(onRunningChange);
  useEffect(() => {
    onRunningRef.current = onRunningChange;
  }, [onRunningChange]);
  useEffect(() => {
    onRunningRef.current?.(running);
  }, [running]);
  const [wrongNotes, setWrongNotes] = useState<PlayedMark[]>([]);
  const statusRef = useRef<Record<string, MatchResultKind>>({});
  const passRef = useRef(0);

  const openingRef = useRef<ReturnType<typeof createOpeningDetector>>(() => undefined);
  const restUntil = useRef(0);
  const calibratingRef = useRef(false);
  const keepAwake = useWakeLock();

  const handleInput = useCallback((e: InputEvent) => {
    if (calibratingRef.current) return; // taps along with the clicks are not practice
    let run = runRef.current;
    if (e.type === 'noteon') {
      keepAwake();
      if (run?.finishTimer) {
        // the piece is over and the player plays on: this may already be the next run
        void stopRef.current();
        run = null;
      }
      if (!run && modeRef.current !== 'follow' && e.rawMs >= restUntil.current) {
        const opening = openingRef.current(e.note);
        if (opening) {
          pressedRef.current.add(e.note.pitch);
          onNoteRef.current?.(e.note);
          startRef.current({ opening });
          return;
        }
      }
    }
    if (!run && modeRef.current === 'follow') followInputRef.current(e);
    if (e.type === 'noteon') {
      pressedRef.current.add(e.note.pitch);
      onNoteRef.current?.(e.note);
      if (run) {
        run.lastNoteMs = performance.now();
        if (run.mode === 'playalong' && e.note.onMs < run.t0 - EARLY_NOTES_MS) return;
        run.recorder.addNoteOn(e.note);
        run.client.note(e.note);
      }
    } else if (e.type === 'noteoff') {
      pressedRef.current.delete(e.pitch);
      run?.recorder.addNoteOff(e.pitch, e.ms);
      setWrongNotes((ws) => (ws.some((w) => w.offMs === undefined && w.pitch === e.pitch) ? ws.map((w) => (w.offMs === undefined && w.pitch === e.pitch ? { ...w, offMs: performance.now() } : w)) : ws));
    } else if (e.type === 'pedal') {
      run?.recorder.addPedal({ ms: e.ms, down: e.down });
    }
  }, [keepAwake]);

  const midi = useMidi(handleInput, { keyboard: keyboardOn });

  // Idle preview: keyboard shows the first expected chord.
  useEffect(() => {
    if (runRef.current) return;
    openingRef.current = createOpeningDetector(openingPitches(song, hands, range));
    const first = playableNotes(song, hands).filter((n) => !range || (n.measure >= range[0] && n.measure <= range[1]));
    const beat = first[0]?.onsetBeats ?? 0;
    frameRef.current = { ...frameRef.current, beat, expected: first.filter((n) => Math.abs(n.onsetBeats - beat) < 0.05).map((n) => n.pitch) };
    setCursorBeat(beat);
    if (first[0]) setMeasure(first[0].measure);
  }, [song, hands, range, running]);

  const onUpdate = useCallback((records: MatchRecord[], state: MatcherState) => {
    const run = runRef.current;
    if (!run) return;
    run.recorder.addMatches(records);
    if (state.pass !== passRef.current) {
      passRef.current = state.pass;
      statusRef.current = {};
      setWrongNotes([]);
      setPass(state.pass);
      setColourEpoch((x) => x + 1);
    }
    const others = state.otherPlayed.filter((id) => !statusRef.current[id]);
    if (records.length || others.length) {
      const next = { ...statusRef.current };
      for (const id of others) next[id] = 'correct';
      for (const r of records) if (r.scoreNoteId) next[r.scoreNoteId] = r.result;
      statusRef.current = next;
      setNoteStatus(next);
      const played = run.recorder.session.played;
      const slips = records.flatMap((r): PlayedMark[] => {
        const key = r.result === 'wrong' || r.result === 'extra' ? played[r.playedIndex ?? -1] : undefined;
        if (!key) return [];
        const beat = song.notes.find((n) => n.id === r.scoreNoteId)?.onsetBeats ?? state.beat;
        return [{ id: r.playedIndex!, pitch: key.pitch, beat, offMs: pressedRef.current.has(key.pitch) ? undefined : performance.now() }];
      });
      if (slips.length) setWrongNotes((ws) => [...ws.filter((w) => !slips.some((s) => s.pitch === w.pitch && Math.abs(s.beat - w.beat) < 0.05)), ...slips]);
      setCounts((c) => {
        const n = { ...c };
        for (const r of records) n[r.result]++;
        return n;
      });
    }
    const target = state.expected[0]?.onsetBeats ?? state.beat;
    setCursorBeat((b) => (Math.abs(b - target) > 1e-6 ? target : b));
    setMeasure(state.measure);
    frameRef.current.expected = state.pendingPitches;
    frameRef.current.noteStatus = statusRef.current;
    if (run.mode === 'wait') frameRef.current.beat = state.beat;
    if (state.lastComplete > run.judgedPass) {
      const p = state.lastComplete;
      run.judgedPass = p;
      const s = run.recorder.session;
      const accuracy = accuracyOf(countRecords(s.matches.filter((m) => m.pass === p)));
      const { task: t, speedUp: faster } = goalRef.current;
      const clean = t ? isCleanPass(t, s, p, song) : accuracy >= CLEAN_ACCURACY;
      setPassResult({ pass: p + 1, clean, accuracy });
      if (clean) {
        const n = ++goalRef.current.cleanRuns;
        setCleanRuns(n);
        if (t && n >= goalRef.current.need) {
          restUntil.current = performance.now() + TASK_DONE_REST_MS;
          void stopRef.current();
          return;
        }
        if (faster && run.loop && run.mode === 'playalong' && run.tempoPct < 100) {
          const next = Math.min(100, run.tempoPct + TEMPO_STEP);
          void stopRef.current({ quiet: true });
          setTempoPct(next);
          startRef.current({ tempoPct: next, notBefore: run.t0 + (p + 1) * run.passLenMs });
          setMessage(`Clean! Now ${next}% tempo.`);
          return;
        }
      }
    }
    if (state.finished && !run.finishTimer) run.finishTimer = setTimeout(() => void stopRef.current(), 1200);
  }, [song]);

  const stop = useCallback(async ({ abandoned = false, immediately = false, quiet = false }: StopOptions = {}) => {
    const run = runRef.current;
    if (!run) return;
    runRef.current = null;
    cancelAnimationFrame(run.raf);
    clearTimeout(run.finishTimer);
    metronomeRef.current.stop();
    setRunning(false);
    setCountIn(0);
    try {
      if (!run.recorder.session.played.length) return; // nothing was played: nothing to judge
      const results = immediately ? undefined : await run.client.getResults();
      const session = run.recorder.finish();
      session.matches = trimRun(results?.records ?? session.matches, results?.passes ?? [], abandoned);
      await saveSession(session);
      const repeats = results?.passes.filter((p) => p.complete).length ?? 0;
      if (!quiet) setMessage(`Saved: ${Math.round(accuracyOf(countRecords(session.matches)) * 100)}% accuracy${run.loop && repeats ? `, ${repeats} full repeat${repeats === 1 ? '' : 's'}` : ''}.`);
      onSessionSaved?.(session);
    } catch (err) {
      setMessage(`Could not save the session: ${(err as Error)?.message ?? err}`);
    } finally {
      run.client.dispose();
    }
  }, [onSessionSaved]);
  const stopRef = useRef(stop);
  useEffect(() => {
    stopRef.current = stop;
  }, [stop]);

  const start = useCallback(({ opening, tempoPct: pct = tempoPct, notBefore = 0 }: StartOptions = {}) => {
    if (runRef.current) return;
    const app = loadSettings();
    if (mode === 'follow') return;
    const settings: SessionSettings = { mode, hands, tempoPct: pct, ...(loop ? { loop } : {}) };
    const bpm = (song.tempoBpm * pct) / 100;
    const from = song.measures.find((m) => m.index === (range?.[0] ?? firstBar)) ?? song.measures[0];
    const lastLoopBar = loop ? song.measures.find((m) => m.index === loop[1]) : undefined;
    const rangeStartBeat = from?.startBeats ?? 0;
    const rangeEndBeat = lastLoopBar ? lastLoopBar.startBeats + lastLoopBar.lengthBeats : Infinity;
    const { beatsPerBar, clickMs, clicks } = countInOf(from, bpm);
    getAudioContext(); // unlock audio inside the click handler
    const now = Math.max(performance.now(), notBefore);
    const countInMs = mode === 'playalong' ? clicks * clickMs : 0;
    const t0 = mode === 'wait' && opening ? opening[0].onMs : now + countInMs + 150;
    statusRef.current = {};
    passRef.current = 0;
    setNoteStatus({});
    setWrongNotes([]);
    setCounts(emptyCounts());
    setPass(0);
    setColourEpoch((x) => x + 1);
    setMessage(undefined);
    const recorder = createSessionRecorder(song.id, settings);
    const client = createMatcherClient(song, settings, { startMeasure: from?.index, timingWindowScale: app.timingWindowScale, missGraceMs: app.latencyMs + (getMidi().getSnapshot().remote ? LINK_GRACE_MS : 40) }, (r, s) => {
      if (runRef.current === run) onUpdate(r, s); // late updates of an ended run are not for the next one
    });
    const run: Running = {
      client, recorder, t0, bpm, rangeStartBeat, mode,
      passLenMs: Number.isFinite(rangeEndBeat) ? beatsToMs(rangeEndBeat - rangeStartBeat, bpm) : Infinity,
      loop: !!loop, raf: 0, tempoPct: pct, clickMs, countInClicks: clicks, lastNoteMs: performance.now(), judgedPass: -1,
    };
    runRef.current = run;
    setPassResult(undefined);
    client.start(t0);
    if (mode === 'wait') {
      for (const n of opening ?? []) {
        recorder.addNoteOn(n);
        client.note(n);
      }
    }
    if (mode === 'playalong' || metronomeOn) {
      metronomeRef.current.start({
        firstBeatMs: t0 - countInMs,
        bpm: 60000 / clickMs,
        beatsPerBar,
        maxClicks: metronomeOn ? Infinity : clicks,
      });
    }
    const loopFn = () => {
      const r = runRef.current;
      if (!r) return;
      r.raf = requestAnimationFrame(loopFn);
      const t = performance.now();
      if (r.mode === 'playalong') {
        r.client.tick(t);
        let rel = t - r.t0;
        if (r.loop && rel > 0) rel %= r.passLenMs;
        frameRef.current.beat = r.rangeStartBeat + msToBeats(rel, r.bpm);
        setCountIn(t < r.t0 ? Math.min(r.countInClicks, Math.ceil((r.t0 - t) / r.clickMs)) : 0);
      }
      frameRef.current.pressed = pressedRef.current;
    };
    run.raf = requestAnimationFrame(loopFn);
    setRunning(true);
  }, [mode, hands, tempoPct, loop, range, firstBar, song, metronomeOn, onUpdate]);
  const startRef = useRef(start);
  const goalRef = useRef({ task, speedUp, need: runsNeeded, cleanRuns });
  useEffect(() => {
    startRef.current = start;
    goalRef.current = { ...goalRef.current, task, speedUp };
  });

  /** Go on from this bar, in every mode. A run in progress is saved; the next one starts there. */
  const goToFollow = follow.goTo;
  const goToBar = (bar: number) => {
    if (task) {
      setMessage(`This task stays on bars ${task.measures[0]}–${task.measures[1]}. Clear it to go elsewhere.`);
      return;
    }
    const to = positionAtBar(song, hands, bar)?.measure;
    if (to === undefined) return; // only rests from here on
    setMessage(undefined);
    void stop({ abandoned: true });
    setStartBar(to);
    if (loop) {
      // the loop moves along and keeps its length
      setLoopA(to);
      setLoopB(Math.min(lastBar, to + loop[1] - loop[0]));
    }
    goToFollow(to);
  };
  const backToTop = () => {
    goToBar(firstBar);
    setShowCursor((x) => x + 1);
  };

  // The player has stopped: end the run, so the next one can begin with the opening chord.
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      const r = runRef.current;
      if (!r) return;
      const idle = performance.now() - Math.max(r.lastNoteMs, r.t0);
      const limit = r.mode === 'wait' ? WAIT_IDLE_MS : clamp(r.loop ? r.passLenMs : Infinity, PLAYALONG_IDLE_MIN_MS, PLAYALONG_IDLE_MAX_MS);
      if (idle >= limit) void stopRef.current({ abandoned: true });
    }, 500);
    return () => clearInterval(id);
  }, [running]);

  // Closing, reloading or leaving the tab must not lose what was played.
  const endFollow = follow.end;
  useEffect(() => {
    const save = () => {
      if (document.visibilityState !== 'hidden') return;
      void endFollow();
      void stopRef.current({ immediately: true, abandoned: true });
    };
    const leave = () => {
      void endFollow();
      void stopRef.current({ immediately: true, abandoned: true });
    };
    document.addEventListener('visibilitychange', save);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('visibilitychange', save);
      window.removeEventListener('pagehide', leave);
    };
  }, [endFollow]);

  // Notes that made the app open this song belong to its first session.
  useEffect(() => {
    if (!followMode) return;
    const id = setTimeout(() => {
      for (const note of takeCarriedNotes(song.id)) followInputRef.current({ type: 'noteon', note, rawMs: note.onMs, source: 'midi' });
    });
    return () => clearTimeout(id);
  }, [song.id, followMode]);

  // Stop (and save) when unmounting or when the song changes.
  useEffect(() => () => void stopRef.current(), [song]);

  // Follow mode: cursor, piano roll and colours follow the player.
  useEffect(() => {
    if (!followMode) {
      followBeatRef.current = undefined;
      return;
    }
    frameRef.current.noteStatus = follow.noteStatus;
    const pos = follow.position;
    if (!pos) return;
    frameRef.current.expected = pos.expected;
    followBeatRef.current = pos.nextBeat ?? pos.beat;
  }, [followMode, follow.position, follow.noteStatus]);
  const followPos = followMode ? follow.position : undefined;
  const sheetBeat = followPos ? (followPos.nextBeat ?? followPos.beat) : cursorBeat;

  // Keep the roll's pressed keys live while idle too; in follow mode glide to the player's position.
  const getFrame = useCallback((): RollFrame => {
    const f = frameRef.current;
    f.pressed = pressedRef.current;
    const target = followBeatRef.current;
    if (target !== undefined && !runRef.current) {
      const d = target - f.beat;
      f.beat = Math.abs(d) < 0.01 || Math.abs(d) > 16 ? target : f.beat + d * 0.15;
    }
    return f;
  }, []);

  const calibrate = async () => {
    setCalib('running');
    calibratingRef.current = true;
    try {
      const r = await runCalibration({ subscribe: (fn) => midi.manager.subscribe(fn), audioContext: getAudioContext() });
      setCalib(r);
      if (r.ok) midi.setLatency(Math.max(0, r.offsetMs));
    } catch (err) {
      setMessage(`Calibration failed: ${(err as Error)?.message ?? err}`);
      setCalib(undefined);
    } finally {
      calibratingRef.current = false;
    }
  };

  const accuracy = accuracyOf(counts);
  const judged = Object.values(counts).reduce((a, b) => a + b, 0);
  const live = pianoLive(midi);
  const midiMessage = midiStatusMessage(midi);

  const opening = useMemo(() => openingPitches(song, hands, range), [song, hands, range]);

  const setup = (
    <>
      {midi.remote && <PianoCheck />}
      {!midi.remote && <label>
        Input{' '}
        <select value={midi.selectedId ?? ''} onChange={(e) => midi.select(e.target.value || undefined)} disabled={midi.status !== 'ready'}>
          <option value="">{midi.inputs.length ? 'Choose a MIDI device' : 'No MIDI device'}</option>
          {midi.inputs.map((i) => (
            <option key={i.id} value={i.id} disabled={!i.connected}>
              {i.name}
              {i.connected ? '' : ' (disconnected)'}
            </option>
          ))}
        </select>
      </label>}
      <label className="pr-check">
        <input type="checkbox" checked={keyboardOn} onChange={(e) => setKeyboardOn(e.target.checked)} /> Computer keyboard
      </label>
      {keyboardOn && (
        <span className="pr-hint">
          A W S E D F T G Y H U J K = C{4 + midi.keyboardOctave}…C{5 + midi.keyboardOctave}, Z / X = octave down / up
        </span>
      )}
      <button type="button" className="pr-btn" onClick={calibrate} disabled={calib === 'running'} title="Play along with 8 clicks to measure input latency">
        {calib === 'running' ? 'Tap along…' : `Latency ${midi.latencyMs} ms`}
      </button>
      {calib && calib !== 'running' && (
        <span className="pr-hint">
          {calib.ok ? `Calibrated: ${calib.offsetMs} ms (±${calib.spreadMs}).` : `Calibration unclear (${calib.samples.length} taps, spread ${calib.spreadMs} ms): try again.`}
        </span>
      )}
    </>
  );

  return (
    <div className={`pr-screen pr-view-${view} ${fullPage ? 'pr-full' : ''}`}>
      <header className="pr-header">
        <h2 className="pr-title">{song.title}</h2>
        {song.composer && <span className="pr-sub">{song.composer}</span>}
      </header>
      {midiMessage && <p className={`pr-banner ${midi.status === 'ready' ? '' : 'pr-warn'}`}>{midiMessage}</p>}
      {!live && !midi.remote && <div className="pr-midi">{setup}</div>}

      <section className={`pr-controls ${followMode ? 'follow' : ''}`} aria-label="Practice controls">
        <div className="pr-group">
          <span className="pr-label" aria-hidden>Mode</span>
          <Seg
            label="Mode"
            value={mode}
            onChange={setMode}
            disabled={running}
            options={[['follow', 'Follow'], ['wait', 'Wait'], ['playalong', 'Play-along']]}
          />
        </div>
        <fieldset disabled={running}>
          <div className="pr-group">
            <span className="pr-label" aria-hidden>Hands</span>
            <Seg label="Hands" value={hands} onChange={setHands} options={[['L', 'Left'], ['both', 'Both'], ['R', 'Right']]} />
          </div>
          {!followMode && (
            <>
              {(mode === 'playalong' || metronomeOn) && <label className="pr-tempo">
                <span>
                  Tempo {tempoPct}% <span className="pr-sub">{Math.round((song.tempoBpm * tempoPct) / 100)} bpm</span>
                </span>
                <input type="range" min={40} max={100} step={5} value={tempoPct} onChange={(e) => setTempoPct(Number(e.target.value))} />
              </label>}
              <div className="pr-group">
                <label className="pr-check">
                  <input type="checkbox" aria-label="Loop bars" checked={loopOn} onChange={(e) => setLoopOn(e.target.checked)} /> Loop
                </label>
                <input type="number" min={1} max={lastBar} value={loopA} aria-label="First bar of the loop" onChange={(e) => setLoopA(Number(e.target.value))} disabled={!loopOn} />
                <span>to</span>
                <input type="number" min={1} max={lastBar} value={loopB} aria-label="Last bar of the loop" onChange={(e) => setLoopB(Number(e.target.value))} disabled={!loopOn} />
              </div>
              <label className="pr-check">
                <input type="checkbox" checked={metronomeOn} onChange={(e) => setMetronomeOn(e.target.checked)} /> Metronome
              </label>
              {mode === 'playalong' && loopOn && (
                <label className="pr-check" title="After every clean repeat the tempo goes up 5%, with a new count-in">
                  <input type="checkbox" checked={speedUp} onChange={(e) => setSpeedUp(e.target.checked)} /> Speed up
                </label>
              )}
            </>
          )}
        </fieldset>
        {followMode ? (
          <div className="pr-follow-actions">
            <span className={`pr-follow-status ${follow.active ? 'on' : ''}`} data-testid="follow-status">
              {follow.active ? `Following you${hands === 'both' && follow.scoredHands !== 'both' ? ` (${follow.scoredHands === 'L' ? 'left' : 'right'} hand)` : ''}` : 'Just play – the app follows you'}
            </span>
            <button type="button" className="pr-btn" onClick={follow.clearMarks} disabled={!follow.passes.length}>
              Clear marks
            </button>
          </div>
        ) : (
          <button type="button" className={`pr-start ${running ? 'stop' : ''}`} onClick={() => (running ? void stop() : start())}
            title={running ? undefined : 'Or just play the first notes'}>
            {running ? 'Stop' : 'Start'}
          </button>
        )}
      </section>

      <div className="pr-live">
        {followMode ? (
          <section className="pr-stats" aria-label="Score">
            <Stat label="Bar" value={follow.position?.measure ?? '–'} big />
            <Stat label="Accuracy" value={follow.totals.accuracy === undefined ? '–' : `${Math.round(follow.totals.accuracy * 100)}%`} big />
            <Stat label="Played" value={follow.passes.filter((p) => p.final).length} />
            <Stat label="Correct" value={follow.totals.hits - follow.totals.early - follow.totals.late} kind="correct" />
            <Stat label="Early" value={follow.totals.early} kind="early" />
            <Stat label="Late" value={follow.totals.late} kind="late" />
            <Stat label="Wrong" value={follow.totals.wrong} kind="wrong" />
            <Stat label="Missed" value={follow.totals.missed} kind="missed" />
            <Stat label="Extra" value={follow.totals.extra} kind="extra" />
          </section>
        ) : (
          <section className="pr-stats" aria-label="Score">
            <Stat label="Bar" value={measure} big />
            <Stat label="Accuracy" value={judged ? `${Math.round(accuracy * 100)}%` : '–'} big />
            <Stat label="Correct" value={counts.correct} kind="correct" />
            <Stat label="Early" value={counts.early} kind="early" />
            <Stat label="Late" value={counts.late} kind="late" />
            <Stat label="Wrong" value={counts.wrong} kind="wrong" />
            <Stat label="Missed" value={counts.missed} kind="missed" />
            <Stat label="Extra" value={counts.extra} kind="extra" />
            {loop && <Stat label="Pass" value={pass + 1} />}
          </section>
        )}
        {/* Fixed height: neither the bar results nor a message may move the music. */}
        <div className="pr-feedback">
          {followMode ? (
            <BarResults passes={follow.passes} />
          ) : (
            <div className="pr-run" data-testid="run-status">
              {task && (
                <span className="pr-dots" role="img" aria-label={`${Math.min(cleanRuns, runsNeeded)} of ${runsNeeded} clean runs`}>
                  {Array.from({ length: runsNeeded }, (_, i) => <span key={i} className={i < cleanRuns ? 'on' : ''} />)}
                </span>
              )}
              {passResult && (
                <span className={`pr-bar ${passResult.clean ? 'good' : 'ok'}`}>
                  {loop ? `Repeat ${passResult.pass}` : 'Result'}: {passResult.clean ? 'clean' : `${Math.round(passResult.accuracy * 100)}%`}
                </span>
              )}
              {!running && opening.length > 0 && (
                <strong>
                  Play {opening.map(pitchName).join(' + ')} to {mode === 'playalong' ? 'start the count-in' : 'start'}
                </strong>
              )}
            </div>
          )}
          <p className="pr-message" role="status" title={message}>
            {message}
          </p>
        </div>
        <div className="pr-tools">
          <button type="button" className="pr-btn" onClick={backToTop} disabled={!!task} title="Back to the first bar">Back to top</button>
          {view !== 'roll' && (
            <div className="pr-seg" role="group" aria-label="Size of the music">
              <button type="button" aria-label="Smaller music" title="Smaller music" disabled={zoom <= ZOOM_MIN} onClick={() => zoomBy(-ZOOM_STEP)}>−</button>
              <button type="button" aria-label="Larger music" title="Larger music" disabled={zoom >= ZOOM_MAX} onClick={() => zoomBy(ZOOM_STEP)}>+</button>
            </div>
          )}
          <button type="button" className="pr-btn" aria-pressed={fullPage} onClick={() => setFullPage(!fullPage)}>
            {fullPage ? 'Show controls' : 'Full page'}
          </button>
          {(live || midi.remote) && (
            <details className="pr-setup">
              <summary>Piano setup</summary>
              <div className="pr-midi pr-setup-panel">{setup}</div>
            </details>
          )}
        </div>
      </div>

      {countIn > 0 && (
        <div className="pr-count" aria-hidden>
          {countIn}
        </div>
      )}
      {(view === 'sheet' || view === 'both') && (
        <SheetMusicView
          song={song}
          zoom={zoom}
          cursorBeat={sheetBeat}
          noteStatus={followMode ? follow.noteStatus : noteStatus}
          wrongNotes={followMode ? undefined : wrongNotes}
          colourEpoch={followMode ? -1 - follow.colourEpoch : colourEpoch}
          onPickBar={goToBar}
          showCursor={showCursor}
        />
      )}
      {(view === 'roll' || view === 'both') && (
        <PianoRollView song={song} hands={hands} getFrame={getFrame} loop={followMode ? undefined : loop} onPickBar={goToBar} />
      )}
    </div>
  );
}

function midiStatusMessage({ status, error, inputs, connected, remote }: MidiSnapshot): string | undefined {
  if (remote?.state === 'connecting') return 'Connecting to your computer… Check that it is awake with this site open.';
  if (remote?.state === 'connected') return remote.pianoConnected ? undefined : 'Your computer is linked, but it has no piano. Switch the piano on and check it there.';
  switch (status) {
    case 'unsupported':
    case 'denied':
    case 'error':
      return error;
    case 'idle':
      return 'Press Connect piano (top right) to use your piano. The computer keyboard works meanwhile.';
    case 'pending':
      return 'Waiting for MIDI permission… (allow it in the browser prompt; in Firefox this can take up to 15 seconds)';
    case 'ready':
      if (!inputs.length) return 'No MIDI device found. Connect your piano by USB and switch it on; it will be picked up automatically.';
      if (!connected) return 'Choose your piano in the Input list.';
      return undefined;
    default:
      return undefined;
  }
}

function Seg<T extends string>({ label, value, onChange, options, disabled }: { label: string; value: T; onChange: (v: T) => void; options: [T, string][]; disabled?: boolean }) {
  return (
    <div className="pr-seg" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} disabled={disabled} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

function Stat({ label, value, kind, big }: { label: string; value: number | string; kind?: MatchResultKind; big?: boolean }) {
  return (
    <div className={`pr-stat ${kind ?? ''} ${big ? 'big' : ''}`}>
      <div className="pr-stat-value">{value}</div>
      <div className="pr-stat-label">{label}</div>
    </div>
  );
}

/** Follow mode: the latest bar results ("Bar 5: 7/8") on one row, newest on the right (first in the list; older ones drop off the left). */
function BarResults({ passes }: { passes: BarPass[] }) {
  const shown = passes.slice(-12).reverse();
  if (!shown.length) {
    return <p className="pr-hint">Play from anywhere, or tap a bar to go there. Each bar is marked once you move on to the next one.</p>;
  }
  return (
    <ol className="pr-bars" aria-label="Bar results" data-testid="bar-results">
      {shown.map((p, i) => {
        const clean = p.hits === p.expected && !p.extras.length;
        const timing = p.notes.some((n) => n.result === 'early' || n.result === 'late');
        const grade = clean && !timing ? 'good' : p.expected && p.hits / p.expected >= 0.75 ? 'ok' : 'bad';
        const extra = p.extras.length ? ` +${p.extras.length} extra` : '';
        return (
          <li key={`${p.id}-${p.measure}-${passes.length - i}`} className={`pr-bar ${grade} ${p.final ? '' : 'provisional'}`} title={p.final ? undefined : 'Not final yet'}>
            Bar {p.measure}: {p.hits}/{p.expected}
            {extra}
          </li>
        );
      })}
    </ol>
  );
}
