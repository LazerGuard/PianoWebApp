// Practice screen: MIDI device, mode/hands/tempo/loop controls, notation + piano roll, live judgement, session saving.
// Modes: Follow (default: no Start button, the app follows the player and scores each bar afterwards),
// Wait and Play-along (started with Start).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { beatsToMs, msToBeats, playableNotes } from '../../core/music';
import { loadSettings, saveSettings } from '../../core/settings';
import type { HandsSetting, MatchRecord, MatchResultKind, PlayedNote, Session, SessionSettings, Song } from '../../core/types';
import { accuracyOf, emptyCounts, type MatchCounts, type MatcherState } from '../../matcher/matcher';
import { createMatcherClient, type MatcherClient } from '../../matcher/client';
import { createSessionRecorder, saveSession, type SessionRecorder } from '../../matcher/session';
import { runCalibration, type CalibrationResult } from '../../midi/calibration';
import type { InputEvent } from '../../midi/events';
import { useMidi } from '../../midi/useMidi';
import { Metronome, getAudioContext } from './metronome';
import { PianoRollView, type RollFrame } from './PianoRollView';
import { SheetMusicView } from './SheetMusicView';
import { useFollowSession } from './useFollowSession';
import type { BarPass } from '../../matcher/follow';
import './practice.css';

export type PracticeScreenProps = {
  song: Song;
  initialSettings?: Partial<SessionSettings>;
  onSessionSaved?(s: Session): void;
  onNote?(n: PlayedNote): void;
  /** Start with the metronome switched on (e.g. for a task about rushing or dragging). */
  initialMetronome?: boolean;
  /** Called when a run starts (true) or stops (false). */
  onRunningChange?(running: boolean): void;
  /** Called with the practice mode whenever it changes (and once on mount). */
  onModeChange?(mode: PracticeMode): void;
};

export type PracticeMode = 'follow' | 'wait' | 'playalong';

type View = 'sheet' | 'roll' | 'both';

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
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function PracticeScreen({ song, initialSettings, onSessionSaved, onNote, initialMetronome, onRunningChange, onModeChange }: PracticeScreenProps) {
  const lastBar = song.measures[song.measures.length - 1]?.index ?? 1;
  const [mode, setMode] = useState<PracticeMode>(initialSettings?.mode === 'playalong' ? 'playalong' : initialSettings?.mode === 'wait' ? 'wait' : 'follow');
  const [hands, setHands] = useState<HandsSetting>(initialSettings?.hands ?? 'both');
  const [tempoPct, setTempoPct] = useState(clamp(initialSettings?.tempoPct ?? 100, 40, 100));
  const [loopOn, setLoopOn] = useState(!!initialSettings?.loop);
  const [loopA, setLoopA] = useState(initialSettings?.loop?.[0] ?? 1);
  const [loopB, setLoopB] = useState(initialSettings?.loop?.[1] ?? Math.min(lastBar, 4));
  const [metronomeOn, setMetronomeOn] = useState(!!initialMetronome);
  const [view, setView] = useState<View>(song.musicXml ? 'both' : 'roll');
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
  const statusRef = useRef<Record<string, MatchResultKind>>({});
  const passRef = useRef(0);

  const handleInput = useCallback((e: InputEvent) => {
    const run = runRef.current;
    if (!run && modeRef.current === 'follow') followInputRef.current(e);
    if (e.type === 'noteon') {
      pressedRef.current.add(e.note.pitch);
      onNoteRef.current?.(e.note);
      if (run) {
        run.recorder.addNoteOn(e.note);
        run.client.note(e.note);
      }
    } else if (e.type === 'noteoff') {
      pressedRef.current.delete(e.pitch);
      run?.recorder.addNoteOff(e.pitch, e.ms);
    } else if (e.type === 'pedal') {
      run?.recorder.addPedal({ ms: e.ms, down: e.down });
    }
  }, []);

  const midi = useMidi(handleInput, { keyboard: keyboardOn });

  // Idle preview: keyboard shows the first expected chord.
  useEffect(() => {
    if (runRef.current) return;
    const first = playableNotes(song, hands).filter((n) => !loop || (n.measure >= loop[0] && n.measure <= loop[1]));
    const beat = first[0]?.onsetBeats ?? 0;
    frameRef.current = { ...frameRef.current, beat, expected: first.filter((n) => Math.abs(n.onsetBeats - beat) < 0.05).map((n) => n.pitch) };
    setCursorBeat(beat);
  }, [song, hands, loop]);

  const onUpdate = useCallback((records: MatchRecord[], state: MatcherState) => {
    const run = runRef.current;
    if (!run) return;
    run.recorder.addMatches(records);
    if (state.pass !== passRef.current) {
      passRef.current = state.pass;
      statusRef.current = {};
      setPass(state.pass);
      setColourEpoch((x) => x + 1);
    }
    if (records.length) {
      const next = { ...statusRef.current };
      for (const r of records) if (r.scoreNoteId) next[r.scoreNoteId] = r.result;
      statusRef.current = next;
      setNoteStatus(next);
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
    if (state.finished && !run.finishTimer) run.finishTimer = setTimeout(() => void stopRef.current(), 1200);
  }, []);

  const stop = useCallback(async () => {
    const run = runRef.current;
    if (!run) return;
    runRef.current = null;
    cancelAnimationFrame(run.raf);
    clearTimeout(run.finishTimer);
    metronomeRef.current.stop();
    setRunning(false);
    run.client.tick(performance.now());
    try {
      const results = await run.client.getResults();
      const session = run.recorder.finish();
      session.matches = results.records;
      await saveSession(session);
      setMessage(`Session saved: ${Math.round(results.accuracy * 100)}% accuracy over ${results.passes.length} pass${results.passes.length === 1 ? '' : 'es'}.`);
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

  const start = useCallback(() => {
    if (runRef.current) return;
    const app = loadSettings();
    if (mode === 'follow') return;
    const settings: SessionSettings = { mode, hands, tempoPct, ...(loop ? { loop } : {}) };
    const bpm = (song.tempoBpm * tempoPct) / 100;
    const firstBar = song.measures.find((m) => m.index === (loop?.[0] ?? 1)) ?? song.measures[0];
    const lastLoopBar = loop ? song.measures.find((m) => m.index === loop[1]) : undefined;
    const rangeStartBeat = firstBar?.startBeats ?? 0;
    const rangeEndBeat = lastLoopBar ? lastLoopBar.startBeats + lastLoopBar.lengthBeats : Infinity;
    const barBeats = firstBar?.lengthBeats ?? 4;
    const beatsPerBar = firstBar ? firstBar.timeSig[0] : 4;
    const clickInterval = (60000 / bpm) * (barBeats / beatsPerBar);
    getAudioContext(); // unlock audio inside the click handler
    const now = performance.now();
    const countIn = mode === 'playalong' ? beatsToMs(barBeats, bpm) : 0;
    const t0 = now + countIn + 150;
    statusRef.current = {};
    passRef.current = 0;
    setNoteStatus({});
    setCounts(emptyCounts());
    setPass(0);
    setColourEpoch((x) => x + 1);
    setMessage(undefined);
    const recorder = createSessionRecorder(song.id, settings);
    const client = createMatcherClient(song, settings, { timingWindowScale: app.timingWindowScale, missGraceMs: app.latencyMs + 40 }, (r, s) => onUpdate(r, s));
    const run: Running = {
      client, recorder, t0, bpm, rangeStartBeat, mode,
      passLenMs: Number.isFinite(rangeEndBeat) ? beatsToMs(rangeEndBeat - rangeStartBeat, bpm) : Infinity,
      loop: !!loop, raf: 0,
    };
    runRef.current = run;
    client.start(t0);
    if (mode === 'playalong' || metronomeOn) {
      metronomeRef.current.start({
        firstBeatMs: t0 - countIn,
        bpm: 60000 / clickInterval,
        beatsPerBar,
        maxClicks: metronomeOn ? Infinity : beatsPerBar,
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
      }
      frameRef.current.pressed = pressedRef.current;
    };
    run.raf = requestAnimationFrame(loopFn);
    setRunning(true);
  }, [mode, hands, tempoPct, loop, song, metronomeOn, onUpdate]);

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
    try {
      const r = await runCalibration({ subscribe: (fn) => midi.manager.subscribe(fn), audioContext: getAudioContext() });
      setCalib(r);
      if (r.ok) midi.setLatency(Math.max(0, r.offsetMs));
    } catch (err) {
      setMessage(`Calibration failed: ${(err as Error)?.message ?? err}`);
      setCalib(undefined);
    }
  };

  const accuracy = accuracyOf(counts);
  const judged = Object.values(counts).reduce((a, b) => a + b, 0);
  const midiMessage = midiStatusMessage(midi.status, midi.error, midi.inputs.length, midi.connected);

  return (
    <div className="pr-screen">
      <header className="pr-header">
        <div>
          <h2 className="pr-title">{song.title}</h2>
          {song.composer && <span className="pr-sub">{song.composer}</span>}
        </div>
        <div className="pr-midi">
          <label>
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
          </label>
          <span className={`pr-dot ${midi.connected ? 'on' : 'off'}`} title={midi.connected ? 'Connected' : 'Not connected'} />
          <label className="pr-check">
            <input type="checkbox" checked={keyboardOn} onChange={(e) => setKeyboardOn(e.target.checked)} /> Computer keyboard
          </label>
          <button type="button" onClick={calibrate} disabled={calib === 'running'} title="Play along with 8 clicks to measure input latency">
            {calib === 'running' ? 'Tap along…' : `Latency ${midi.latencyMs} ms`}
          </button>
        </div>
      </header>
      {midiMessage && <p className={`pr-banner ${midi.status === 'ready' ? '' : 'pr-warn'}`}>{midiMessage}</p>}
      {keyboardOn && (
        <p className="pr-hint">
          Keyboard: A W S E D F T G Y H U J K = C{4 + midi.keyboardOctave}…C{5 + midi.keyboardOctave}, Z / X = octave down / up.
        </p>
      )}
      {calib && calib !== 'running' && (
        <p className="pr-hint">
          {calib.ok ? `Calibrated: ${calib.offsetMs} ms (±${calib.spreadMs}).` : `Calibration unclear (${calib.samples.length} taps, spread ${calib.spreadMs} ms): try again.`}
        </p>
      )}

      <section className="pr-controls">
        <div className="pr-group">
          <span>Mode</span>
          <Seg
            value={mode}
            onChange={setMode}
            disabled={running}
            options={[['follow', 'Follow'], ['wait', 'Wait'], ['playalong', 'Play-along']]}
          />
        </div>
        <fieldset disabled={running}>
          <div className="pr-group">
            <span>Hands</span>
            <Seg value={hands} onChange={setHands} options={[['L', 'Left'], ['both', 'Both'], ['R', 'Right']]} />
          </div>
          {!followMode && (
            <>
              <label className="pr-group">
                <span>Tempo {tempoPct}%</span>
                <input type="range" min={40} max={100} step={5} value={tempoPct} onChange={(e) => setTempoPct(Number(e.target.value))} />
                <span className="pr-sub">{Math.round((song.tempoBpm * tempoPct) / 100)} bpm</span>
              </label>
              <div className="pr-group">
                <label className="pr-check">
                  <input type="checkbox" checked={loopOn} onChange={(e) => setLoopOn(e.target.checked)} /> Loop bars
                </label>
                <input type="number" min={1} max={lastBar} value={loopA} onChange={(e) => setLoopA(Number(e.target.value))} disabled={!loopOn} />
                <span>to</span>
                <input type="number" min={1} max={lastBar} value={loopB} onChange={(e) => setLoopB(Number(e.target.value))} disabled={!loopOn} />
              </div>
              <label className="pr-check">
                <input type="checkbox" checked={metronomeOn} onChange={(e) => setMetronomeOn(e.target.checked)} /> Metronome
              </label>
            </>
          )}
        </fieldset>
        <div className="pr-group">
          <span>View</span>
          <Seg value={view} onChange={setView} options={[['sheet', 'Sheet'], ['roll', 'Roll'], ['both', 'Both']]} />
        </div>
        {followMode ? (
          <div className="pr-follow-actions">
            <span className={`pr-follow-status ${follow.active ? 'on' : ''}`} data-testid="follow-status">
              {follow.active ? 'Following you' : 'Just play – the app follows you'}
            </span>
            <button type="button" className="pr-btn" onClick={follow.clearMarks} disabled={!follow.passes.length}>
              Clear marks
            </button>
          </div>
        ) : (
          <button type="button" className={`pr-start ${running ? 'stop' : ''}`} onClick={() => (running ? void stop() : start())}>
            {running ? 'Stop' : 'Start'}
          </button>
        )}
      </section>

      {followMode ? (
        <>
          <section className="pr-stats" aria-live="polite">
            <Stat label="Accuracy" value={follow.totals.accuracy === undefined ? '–' : `${Math.round(follow.totals.accuracy * 100)}%`} />
            <Stat label="Bars" value={follow.passes.filter((p) => p.final).length} />
            <Stat label="Correct" value={follow.totals.hits - follow.totals.early - follow.totals.late} kind="correct" />
            <Stat label="Early" value={follow.totals.early} kind="early" />
            <Stat label="Late" value={follow.totals.late} kind="late" />
            <Stat label="Wrong" value={follow.totals.wrong} kind="wrong" />
            <Stat label="Missed" value={follow.totals.missed} kind="missed" />
            <Stat label="Extra" value={follow.totals.extra} kind="extra" />
            <Stat label="Bar" value={follow.position?.measure ?? '–'} />
          </section>
          <BarResults passes={follow.passes} />
        </>
      ) : (
        <section className="pr-stats" aria-live="polite">
          <Stat label="Accuracy" value={judged ? `${Math.round(accuracy * 100)}%` : '–'} />
          <Stat label="Correct" value={counts.correct} kind="correct" />
          <Stat label="Early" value={counts.early} kind="early" />
          <Stat label="Late" value={counts.late} kind="late" />
          <Stat label="Wrong" value={counts.wrong} kind="wrong" />
          <Stat label="Missed" value={counts.missed} kind="missed" />
          <Stat label="Extra" value={counts.extra} kind="extra" />
          <Stat label="Bar" value={measure} />
          {loop && <Stat label="Pass" value={pass + 1} />}
        </section>
      )}
      {message && <p className="pr-banner">{message}</p>}

      {(view === 'sheet' || view === 'both') && (
        <SheetMusicView
          song={song}
          cursorBeat={sheetBeat}
          noteStatus={followMode ? follow.noteStatus : noteStatus}
          colourEpoch={followMode ? -1 - follow.colourEpoch : colourEpoch}
        />
      )}
      {(view === 'roll' || view === 'both' || !song.musicXml) && (
        <PianoRollView song={song} hands={hands} getFrame={getFrame} loop={followMode ? undefined : loop} height={view === 'roll' ? 420 : 300} />
      )}
    </div>
  );
}

function midiStatusMessage(status: string, error: string | undefined, nInputs: number, connected: boolean): string | undefined {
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
      if (!nInputs) return 'No MIDI device found. Connect your piano by USB and switch it on; it will be picked up automatically.';
      if (!connected) return 'Choose your piano in the Input list.';
      return undefined;
    default:
      return undefined;
  }
}

function Seg<T extends string>({ value, onChange, options, disabled }: { value: T; onChange: (v: T) => void; options: [T, string][]; disabled?: boolean }) {
  return (
    <div className="pr-seg" role="radiogroup">
      {options.map(([v, label]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} disabled={disabled} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Stat({ label, value, kind }: { label: string; value: number | string; kind?: MatchResultKind }) {
  return (
    <div className={`pr-stat ${kind ?? ''}`}>
      <div className="pr-stat-value">{value}</div>
      <div className="pr-stat-label">{label}</div>
    </div>
  );
}

/** Follow mode: the latest bar results ("Bar 5: 7/8"), newest last. */
function BarResults({ passes }: { passes: BarPass[] }) {
  const shown = passes.slice(-12);
  if (!shown.length) {
    return <p className="pr-hint">Play from anywhere in the piece. Each bar is marked once you move on to the next one.</p>;
  }
  return (
    <ol className="pr-bars" aria-label="Bar results" data-testid="bar-results">
      {shown.map((p, i) => {
        const clean = p.hits === p.expected && !p.extras.length;
        const timing = p.notes.some((n) => n.result === 'early' || n.result === 'late');
        const grade = clean && !timing ? 'good' : p.expected && p.hits / p.expected >= 0.75 ? 'ok' : 'bad';
        const extra = p.extras.length ? ` +${p.extras.length} extra` : '';
        return (
          <li key={`${p.id}-${p.measure}-${i}`} className={`pr-bar ${grade} ${p.final ? '' : 'provisional'}`} title={p.final ? undefined : 'Not final yet'}>
            Bar {p.measure}: {p.hits}/{p.expected}
            {extra}
          </li>
        );
      })}
    </ol>
  );
}
