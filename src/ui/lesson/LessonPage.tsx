// Lesson with the coach: one tap to begin, then everything happens from the piano. The coach says what to do,
// counts in, listens, and picks the next exercise (src/lesson). Fills the screen, for a tablet on the music stand.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { refreshTasksAfterSession } from '../../coach/store';
import { db } from '../../core/db';
import { pitchName, playableNotes } from '../../core/music';
import { loadSettings, saveSettings } from '../../core/settings';
import type { Song } from '../../core/types';
import { LessonRunner, type LessonView } from '../../lesson/runner';
import { handsIn, inBars, splitSections } from '../../lesson/sections';
import { LINES, phraseClips, phraseText } from '../../lesson/speech';
import type { LessonCommand, LessonSave } from '../../lesson/types';
import type { MatchCounts } from '../../matcher/matcher';
import { saveSession } from '../../matcher/session';
import type { InputEvent } from '../../midi/events';
import { getMidi, pianoLive } from '../../midi/midiInput';
import { useMidi } from '../../midi/useMidi';
import { navigate, routeHref } from '../app/router';
import { getAudioContext, Metronome } from '../practice/metronome';
import { PianoRollView, type RollFrame } from '../practice/PianoRollView';
import { SheetMusicView } from '../practice/SheetMusicView';
import { useWakeLock } from '../practice/useWakeLock';
import { slipText } from '../../core/spelling';
import { KeyHint } from './KeyHint';
import { playPiano } from './pianoSound';
import { preloadVoice, speak } from './voice';
import './lesson.css';

/** The lowest key of a full-size piano. */
const LOWEST_KEY = 21;
const LINK_GRACE_MS = 200;
/** Louder than in free practice: the click has to be heard over the piano from a tablet's speaker. */
const CLICK_VOLUME = 0.7;
const HANDS = { L: 'Left hand', R: 'Right hand', both: 'Both hands' };
const COMMANDS: { c: LessonCommand; taps: string; label: string }[] = [
  { c: 'show', taps: '1×', label: 'Play it for me' },
  { c: 'easier', taps: '2×', label: 'Easier' },
  { c: 'skip', taps: '3×', label: 'Move on' },
];

/** What went wrong in the last try: "2 wrong, 3 late". */
const slips = (c: MatchCounts) =>
  ([[c.wrong + c.extra, 'wrong'], [c.missed, 'missed'], [c.early, 'early'], [c.late, 'late']] as const)
    .filter(([n]) => n > 0).map(([n, word]) => `${n} ${word}`).join(', ');

export function LessonPage({ song }: { song: Song }) {
  const [view, setView] = useState<LessonView>();
  const [saved, setSaved] = useState<LessonSave | null>();
  const [voiceOn, setVoiceOn] = useState(() => loadSettings().coachVoice);
  const [coachKey, setCoachKey] = useState(() => loadSettings().coachKey ?? LOWEST_KEY);
  const [pickingKey, setPickingKey] = useState(false);
  const [problem, setProblem] = useState<string>();
  const runner = useRef<LessonRunner | undefined>(undefined);
  const voiceRef = useRef(voiceOn);
  const pickingRef = useRef(false);
  const pressed = useRef(new Set<number>());
  const [down, setDown] = useState<readonly number[]>([]);
  const viewRef = useRef<LessonView | undefined>(undefined);
  const keepAwake = useWakeLock();
  const readFrom = loadSettings().readFrom;
  const showSheet = !!song.musicXml && readFrom !== 'roll';
  const showRoll = !song.musicXml || readFrom !== 'sheet';

  useEffect(() => {
    let gone = false;
    db.lessons.get(song.id).then((s) => !gone && setSaved(s ?? null), () => !gone && setSaved(null));
    return () => {
      gone = true;
      runner.current?.stop();
      runner.current = undefined;
    };
  }, [song.id]);

  const onInput = useCallback((e: InputEvent) => {
    if (e.type === 'noteon') {
      keepAwake();
      pressed.current.add(e.note.pitch);
      setDown([...pressed.current]);
      if (pickingRef.current) {
        pickingRef.current = false;
        setPickingKey(false);
        setCoachKey(e.note.pitch);
        saveSettings({ coachKey: e.note.pitch });
        return;
      }
    } else if (e.type === 'noteoff') {
      pressed.current.delete(e.pitch);
      setDown([...pressed.current]);
    }
    runner.current?.input(e);
  }, [keepAwake]);
  const midi = useMidi(onInput);

  const start = () => {
    getAudioContext(); // allowed because of this click
    keepAwake();
    const settings = loadSettings();
    const metronome = new Metronome();
    const r = new LessonRunner(song, {
      now: () => performance.now(),
      say: (phrases, done) => speak(phrases, voiceRef.current, done),
      play: playPiano,
      metronome: (o) => {
        metronome.start({ ...o, volume: CLICK_VOLUME });
        return () => metronome.stop();
      },
      onAttempt: (session, save) => {
        void (async () => {
          await db.lessons.put(save);
          await saveSession(session);
          await refreshTasksAfterSession(session);
          setProblem(undefined);
        })().catch((e) => {
          console.error('Could not save the lesson', e);
          setProblem('Your progress could not be saved.');
        });
      },
      onChange: (v) => {
        viewRef.current = v;
        setView(v);
      },
    }, {
      coachKey,
      explainKeys: !settings.coachKeyExplained,
      timingWindowScale: settings.timingWindowScale,
      missGraceMs: settings.latencyMs + (getMidi().getSnapshot().remote ? LINK_GRACE_MS : 40),
    }, saved ?? undefined);
    saveSettings({ coachKeyExplained: true });
    const numbers = r.engine.sections.flatMap((s) => phraseClips({ id: 'bars', bars: s.bars }));
    void preloadVoice([...r.engine.step.say.flatMap(phraseClips), ...numbers, ...Object.keys(LINES).filter((l) => LINES[l as keyof typeof LINES])]);
    runner.current = r;
    r.start();
  };

  const toggleVoice = () => {
    voiceRef.current = !voiceOn;
    setVoiceOn(!voiceOn);
    saveSettings({ coachVoice: !voiceOn });
  };

  const getFrame = useCallback((): RollFrame => {
    const v = viewRef.current;
    return { beat: v?.beat ?? 0, pressed: pressed.current, expected: v?.expected ?? [], noteStatus: v?.noteStatus ?? {} };
  }, []);

  const ready = pianoLive(midi) || (midi.remote?.state === 'connected' && midi.remote.pianoConnected);
  const back = routeHref({ page: 'practise', songId: song.id });

  const bars = view?.step.bars;
  const hands = view?.step.hands;
  const overlooked = view?.remind;
  const remind = useMemo(() => (bars && hands && overlooked?.length ? playableNotes(song, hands).filter((n) => inBars(n.measure, bars) && overlooked.includes(n.pitch % 12)).map((n) => n.id) : []), [song, bars, hands, overlooked]);

  if (!view) {
    const parts = saved?.sections.filter((s) => s.learned).length ?? 0;
    const resumed = !!saved && parts > 0;
    return (
      <div className="ls-page ls-start">
        <div className="ls-card">
          <p className="ls-over">Lesson with the coach</p>
          <h1>{song.title}</h1>
          <p className="ls-lead">
            {resumed
              ? `Last time you learned ${parts} of ${saved.sections.length} parts. The coach starts with what you know.`
              : `The coach listens, tells you what to practise next, and goes through the piece with you in ${splitSections(song).length} parts. Your hands stay on the piano.`}
          </p>
          <button type="button" className="ls-go" onClick={start} disabled={saved === undefined}>
            {resumed ? 'Go on with the lesson' : 'Start the lesson'}
          </button>
          {!ready && <p className="ls-warn">No piano connected yet. You can start with the computer keyboard, or connect the piano first.</p>}
          <dl className="ls-help">
            <dt>To begin an exercise</dt>
            <dd>play its first note, or wait for the count-in.</dd>
            <dt>To talk to the coach</dt>
            <dd>
              tap <strong>{coachKey === LOWEST_KEY ? 'the lowest key' : pitchName(coachKey)}</strong>: once to hear it, twice for easier, three times to move on.{' '}
              <button type="button" className="ls-link" onClick={() => {
                pickingRef.current = !pickingKey;
                setPickingKey(!pickingKey);
              }}>
                {pickingKey ? 'Press the key you want now…' : 'Use another key'}
              </button>
              {song.notes.some((n) => n.pitch === coachKey) && <span className="ls-warn"> This piece uses that key itself, so it will not work as a coach key here.</span>}
            </dd>
          </dl>
          <a href={back}>Back to free practice</a>
        </div>
      </div>
    );
  }

  const { step, phase } = view;
  const keyWorks = !song.notes.some((n) => n.pitch === coachKey);
  const addOther = step.kind !== 'listen' && step.hands !== 'both' && handsIn(song, step.bars).length === 2;
  const say = step.say.map(phraseText).filter(Boolean).join(' ');
  const barsText = step.bars[0] === step.bars[1] ? `Bar ${step.bars[0]}` : `Bars ${step.bars[0]}–${step.bars[1]}`;
  const how = step.kind === 'notes' ? 'Your own pace' : `${Math.round((song.tempoBpm * step.tempoPct) / 100)} bpm`;
  const firstBar = `bar ${step.bars[0]}`;
  const goesBack = step.reps > 1 && view.round < step.reps - 1;
  const askReady = phase === 'ready' && step.kind === 'tempo' && !view.taps;
  const playing = phase === 'countin' || phase === 'playing' || phase === 'ready';
  const words = askReady ? 'Press any piano key when you are ready. Then I count you in.' : playing && step.reps > 1 ? (goesBack ? `Play it twice. After bar ${step.bars[1]}, go straight back to ${firstBar}.` : `Second time. It ends after bar ${step.bars[1]}.`) : say;
  const status = view.taps ? `${view.taps}×` : phase === 'listening' ? 'Listen' : phase === 'countin' ? String(view.countIn) : phase === 'playing' ? 'Your turn' : phase === 'ready' ? 'Play the first note' : 'Coach';
  return (
    <div className="ls-page">
      <header className="ls-top">
        <button type="button" className="ls-end" onClick={() => navigate({ page: 'practise', songId: song.id })}>End lesson</button>
        <ol className="ls-parts" aria-label="Parts of the piece">
          {view.sections.map((s, i) => (
            <li key={s.bars[0]} className={`${s.learned ? (s.weak ? 'weak' : 'done') : ''} ${i === view.section ? 'now' : ''}`} title={`Bars ${s.bars[0]}–${s.bars[1]}: ${s.learned ? (s.weak ? 'learned, needs more work' : 'learned') : 'not learned yet'}`} />
          ))}
        </ol>
        <button type="button" className="ls-voice" aria-pressed={voiceOn} onClick={toggleVoice}>{voiceOn ? 'Voice on' : 'Voice off'}</button>
      </header>
      <section className={`ls-coach ls-${phase}`} aria-live="polite">
        {askReady ? (
          <button type="button" className="ls-status" data-testid="lesson-status" onClick={(e) => {
            e.currentTarget.blur();
            runner.current?.countMeIn();
          }}>I’m ready</button>
        ) : <div className={`ls-status ${view.backIn ? 'back' : ''}`} data-testid="lesson-status">{view.backIn ? <span>Back to {firstBar} in <b>{view.backIn}</b></span> : status}</div>}
        <div className="ls-say">
          <p className="ls-now" data-testid="lesson-step">
            <strong>{HANDS[step.hands]}</strong> · {barsText} · {how}{step.reps > 1 ? ' · twice' : ''}
          </p>
          {addOther && <p className="ls-other">Add the {step.hands === 'R' ? 'left' : 'right'} hand whenever you like. It is not scored.</p>}
          {view.slip ? <p className="ls-words ls-slip" data-testid="lesson-slip">{slipText(song, view.slip.played, view.slip.wanted)}</p> : <p className="ls-words">{words}</p>}
        </div>
        {view.last && (
          <div className={`ls-last ${view.last.outcome.grade}`}>
            <strong>{Math.round(view.last.outcome.notes * 100)}%</strong>
            <span>{slips(view.last.counts) || 'last try'}</span>
          </div>
        )}
      </section>
      <div className="ls-commands" role="group" aria-label="Tell the coach">
        {step.kind === 'listen' ? (
          <button type="button" className="ls-skip" onClick={(e) => {
            e.currentTarget.blur();
            runner.current?.skipListening();
          }}>
            Skip listening, let me play <small>or press any key</small>
          </button>
        ) : COMMANDS.map(({ c, taps, label }) => (
          <button key={c} type="button" onClick={(e) => {
            e.currentTarget.blur();
            runner.current?.command(c);
          }}>
            {label} {keyWorks && <small>{coachKey === LOWEST_KEY ? 'lowest key' : pitchName(coachKey)} {taps}</small>}
          </button>
        ))}
      </div>
      {problem && <p className="ls-warn" role="alert">{problem}</p>}
      {showSheet && <SheetMusicView song={song} cursorBeat={view.beat} noteStatus={view.noteStatus} wrongNotes={view.wrongNotes} remind={remind} colourEpoch={view.epoch} zoom={loadSettings().sheetZoom} highlight={step.bars} highlightNote={goesBack && step.kind !== 'listen' ? { text: `↩ back to ${firstBar}`, strong: !!view.backIn } : undefined} />}
      {showRoll && <PianoRollView song={song} hands={step.hands} getFrame={getFrame} loop={step.bars as [number, number]} />}
      {!showRoll && <KeyHint song={song} keys={phase === 'ready' || phase === 'speaking' || phase === 'listening' || view.stuck || (view.slip && step.kind === 'notes') ? view.expected : view.slip ? [view.slip.wanted] : []} strong={view.stuck || !!view.slip} pressed={down} wrong={view.wrongNotes} />}
    </div>
  );
}
