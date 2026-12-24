import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupChords, playableNotes, songFromText } from '../core/music';
import type { Session } from '../core/types';
import { inBars } from './sections';
import { AWAY_MS, demoNotes, HINT_MS, LessonRunner, TAP_WINDOW_MS, type LessonOptions, type LessonView } from './runner';
import type { LessonSave, LessonStep, Phrase } from './types';

const song = songFromText({
  bpm: 100,
  right: 'C4:1 D4:1 E4:1 F4:1 | G4:2 E4:2 | F4:1 A4:1 G4:1 F4:1 | E4:4 | D4:1 E4:1 F4:1 G4:1 | A4:2 F4:2 | E4:1 D4:1 C4:1 D4:1 | C4:4',
  left: 'C3:4 | G2:4 | F2:4 | C3:4 | G2:4 | F2:4 | G2:4 | C3:4',
});
const SAY_MS = 1000;

function setup(opts: LessonOptions = {}, saved?: LessonSave, piece = song) {
  const said: Phrase[][] = [];
  const views: LessonView[] = [];
  const sessions: Session[] = [];
  let save: LessonSave | undefined;
  const log = { silenced: 0, demos: 0, metronomes: 0 };
  const now = () => performance.now();
  const runner = new LessonRunner(piece, {
    now,
    say: (p, done) => {
      said.push(p);
      const t = setTimeout(done, SAY_MS);
      return () => {
        log.silenced++;
        clearTimeout(t);
      };
    },
    play: () => {
      log.demos++;
      return () => undefined;
    },
    metronome: () => {
      log.metronomes++;
      return () => undefined;
    },
    onAttempt: (s, x) => {
      sessions.push(s);
      save = x;
    },
    onChange: (v) => views.push(v),
  }, { coachKey: 21, ...opts }, saved);
  const view = () => views[views.length - 1];
  const press = (pitch: number) => runner.input({ type: 'noteon', note: { pitch, velocity: 60, onMs: now() }, rawMs: now(), source: 'midi' });
  const wait = (ms: number) => vi.advanceTimersByTime(ms);
  /** Plays the current exercise without a mistake, whatever it is. */
  const perform = (s: LessonStep = view().step) => {
    const chords = groupChords(playableNotes(piece, s.hands).filter((n) => inBars(n.measure, s.bars)));
    if (s.kind === 'notes') {
      for (let k = 0; k < s.reps; k++) for (const c of chords) {
        for (const n of c) press(n.pitch);
        wait(400);
      }
      return;
    }
    while (view().phase !== 'playing' && view().step === s) {
      if (view().phase === 'ready') press(100); // any key: ready for the count-in
      wait(10);
    }
    const { notes } = demoNotes(piece, s, now());
    const len = demoNotes(piece, s, 0).endMs;
    const all = Array.from({ length: s.reps }, (_, k) => notes.map((n) => n.pitch).map((p, i) => ({ p, at: notes[i].atMs + k * len }))).flat();
    for (const n of all) {
      wait(Math.max(0, n.at - now()));
      press(n.p);
    }
    wait(800);
  };
  return { runner, said, view, press, wait, perform, sessions, log, saved: () => save };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('LessonRunner', () => {
  it('speaks, waits for the first note, judges, and goes on by itself', () => {
    const t = setup();
    t.runner.start();
    expect(t.view()).toMatchObject({ phase: 'speaking', step: { kind: 'notes', bars: [1, 4], hands: 'both' } });
    t.wait(SAY_MS + 50);
    expect(t.view().phase).toBe('ready');
    t.perform();
    expect(t.sessions).toHaveLength(1);
    expect(t.view().last?.outcome.grade).toBe('clean');
    t.wait(600);
    expect(t.view().step.id).toBeGreaterThan(1);
    expect(t.said.length).toBeGreaterThan(1);
  });

  it('starts at once when the player plays into the instructions', () => {
    const t = setup();
    t.runner.start();
    t.wait(200);
    t.press(60);
    t.press(48);
    expect(t.view().phase).toBe('playing');
    expect(t.log.silenced).toBeGreaterThan(0);
  });

  it('gets through a whole piece without a single click', () => {
    const t = setup();
    t.runner.start();
    for (let i = 0; i < 40 && !t.view().finished; i++) {
      t.wait(SAY_MS + 600);
      if (t.view().step.kind === 'listen') t.wait(20000);
      else t.perform();
      t.wait(500);
    }
    expect(t.view().finished).toBe(true);
    expect(t.sessions.every((s) => s.matches.length > 0)).toBe(true);
    // nobody is hurried on after the last run
    t.wait(SAY_MS + 100);
    expect(t.view().phase).toBe('ready');
  });

  it('shows the keys when the player is stuck, and plays the part after many wrong keys', () => {
    const t = setup();
    t.runner.start();
    t.wait(SAY_MS + 50);
    t.press(60);
    t.press(48);
    t.wait(HINT_MS + 100);
    expect(t.view()).toMatchObject({ stuck: true, expected: [62] });
    for (let i = 0; i < 9; i++) t.press(66);
    expect(t.view().last?.outcome.grade).toBe('lost');
    t.wait(SAY_MS + 600);
    expect(t.view().phase).toBe('listening');
    expect(t.log.demos).toBe(1);
    t.wait(20000);
    expect(t.view().step.kind).toBe('notes');
    expect(t.view().step.hands).toBe('R');
  });

  it('starts for a player who misses the first chord', () => {
    const t = setup();
    t.runner.start();
    t.wait(SAY_MS + 50);
    for (const p of [61, 63]) t.press(p);
    expect(t.view().phase).toBe('ready');
    t.press(66);
    expect(t.view().phase).toBe('playing');
    for (let i = 0; i < 7; i++) t.press(66);
    t.wait(500);
    expect(t.view().last?.outcome.grade).toBe('lost');
  });

  it('waits for a player who is not there, and does not judge them', () => {
    const t = setup();
    t.runner.start();
    t.wait(SAY_MS + 50);
    t.wait(AWAY_MS + 5000);
    expect(t.said[t.said.length - 1]).toEqual([{ id: 'waiting' }]);
    const n = t.said.length;
    t.wait(10 * AWAY_MS);
    expect(t.said).toHaveLength(n); // says it once
    expect(t.sessions).toHaveLength(0);
    t.press(60);
    t.press(48);
    expect(t.view().phase).toBe('playing');
    t.wait(AWAY_MS + 100);
    expect(t.view().phase).toBe('ready');
    expect(t.sessions).toHaveLength(0);
  });

  it('counts in for metronome exercises, and starts over when nobody plays', () => {
    const t = setup();
    t.runner.start();
    t.wait(SAY_MS + 50);
    t.perform(); // clean at an easy pace: the metronome comes next
    t.wait(600 + SAY_MS);
    while (t.view().step.kind !== 'tempo') {
      t.perform();
      t.wait(600 + SAY_MS);
    }
    t.wait(100);
    expect(t.view().phase).toBe('ready');
    expect(t.log.metronomes).toBe(0);
    t.press(100); // any key
    expect(t.view().phase).toBe('countin');
    expect(t.log.metronomes).toBe(1);
    const before = t.sessions.length;
    t.wait(20000);
    expect(t.view().phase).toBe('ready');
    expect(t.sessions).toHaveLength(before);
  });

  it('takes one, two or three taps on the lowest key as commands', () => {
    const t = setup();
    t.runner.start();
    t.wait(SAY_MS + 50);
    t.press(21);
    t.wait(TAP_WINDOW_MS + 20);
    expect(t.view().step.kind).toBe('listen');
    t.wait(SAY_MS + 20000);
    expect(t.view().step).toMatchObject({ kind: 'notes', hands: 'both' });
    for (let i = 0; i < 2; i++) {
      t.press(21);
      t.wait(200);
    }
    t.wait(TAP_WINDOW_MS);
    expect(t.view().step.hands).toBe('R');
    const id = t.view().step.id;
    for (let i = 0; i < 3; i++) {
      t.press(21);
      t.wait(200);
    }
    t.wait(TAP_WINDOW_MS);
    expect(t.view().step.id).toBe(id + 1);
    expect(t.view().step.hands === 'R' && t.view().step.kind === 'notes').toBe(false);
    expect(t.sessions).toHaveLength(0);
  });

  it('leaves the coach key alone when the song needs it', () => {
    expect(setup({ coachKey: 60 }).runner.coachKey).toBeUndefined();
    expect(setup({ coachKey: 21 }).runner.coachKey).toBe(21);
  });
});

describe('one hand asked, two hands played', () => {
  /** Leads to the first exercise with the right hand alone. */
  const toRightHand = (t: ReturnType<typeof setup>) => {
    t.runner.start();
    t.wait(SAY_MS + 50);
    t.runner.command('easier');
    t.wait(SAY_MS + 50);
    expect(t.view()).toMatchObject({ phase: 'ready', step: { hands: 'R', kind: 'notes', bars: [1, 4] } });
  };

  it('does not count the other hand as wrong, and goes on with both hands', () => {
    const t = setup();
    toRightHand(t);
    t.perform({ ...t.view().step, hands: 'both' });
    // the left hand is seen to be heard
    const left = song.notes.filter((n) => n.hand === 'L' && n.measure <= 4).map((n) => t.view().noteStatus[n.id]);
    expect(left).toEqual(['correct', 'correct', 'correct', 'correct']);
    expect(t.view().last).toMatchObject({ outcome: { grade: 'clean', notes: 1 }, step: { hands: 'R' } });
    expect(t.sessions[0].matches.every((m) => m.result === 'correct')).toBe(true);
    t.wait(600);
    expect(t.view().step.hands).toBe('both');
  });

  it('still counts a wrong key of the hand being practised', () => {
    const t = setup();
    toRightHand(t);
    t.press(60);
    t.press(48);
    t.press(61);
    expect(t.view().wrongNotes).toEqual([{ id: 1, pitch: 61, beat: 1, hand: 'R' }]);
    t.runner.input({ type: 'noteoff', pitch: 61, ms: performance.now(), rawMs: performance.now(), source: 'midi' });
    expect(t.view().wrongNotes).toMatchObject([{ pitch: 61, offMs: expect.any(Number) }]);
  });

  it('accepts the other hand first, before the hand being practised begins', () => {
    const t = setup();
    toRightHand(t);
    t.press(48);
    expect(t.view().phase).toBe('ready');
    t.press(60);
    expect(t.view().phase).toBe('playing');
    expect(t.view().wrongNotes).toEqual([]);
  });

  it('stays with one hand when the other one is not played', () => {
    const t = setup();
    toRightHand(t);
    t.perform();
    t.wait(600);
    expect(t.view().step.hands).not.toBe('both');
  });
});

describe('repeats', () => {
  it('with the metronome, counts down to the way back and says so', () => {
    const short = songFromText({ bpm: 100, right: 'C4:1 D4:1 E4:1 F4:1 | G4:2 E4:2' });
    const t = setup({}, undefined, short);
    t.runner.start();
    for (let i = 0; i < 20 && !(t.view().step.kind === 'tempo' && t.view().step.reps === 2); i++) {
      t.wait(SAY_MS + 50);
      if (t.view().step.kind === 'listen') t.runner.skipListening();
      else t.perform();
      t.wait(500);
    }
    expect(t.view().step).toMatchObject({ kind: 'tempo', reps: 2 });
    t.wait(SAY_MS + 50);
    t.runner.countMeIn();
    for (let i = 0; i < 1000 && t.view().phase !== 'playing'; i++) t.wait(10);
    const again = () => t.said.filter((s) => s.some((p) => p.id === 'and-again')).length;
    const before = again();
    expect(t.view().backIn).toBeUndefined();
    const seen: number[] = [];
    for (let i = 0; i < 1000 && t.view().round === 0; i++) {
      const n = t.view().backIn;
      if (n && seen[seen.length - 1] !== n) seen.push(n);
      const e = short.notes[0];
      if (i % 50 === 0) t.press(e.pitch);
      t.wait(10);
    }
    expect(seen).toEqual([4, 3, 2, 1]);
    expect(t.view().backIn).toBeUndefined();
    expect(again()).toBe(before + 1);
  });
});

describe('after a mistake', () => {
  // the opening of a waltz in F: the same left-hand chord with a B flat three times in a row
  const waltz = {
    ...songFromText({ bpm: 120, timeSig: [3, 4], right: 'F4:1 F4:1 A4:1 | C5:1 A4:1 F4:1 | E4:2 D5:1 | C5:3', left: 'F3+A3+C4:3 | F3+A3+C4:3 | E3+Bb3+C4:2 E3+Bb3+C4:1 | E3+Bb3+C4:3' }),
    key: 'F major',
  };
  const leftHand = () => {
    const t = setup({}, undefined, waltz);
    t.runner.start();
    const there = () => t.view().step.hands === 'L' && t.view().step.kind === 'notes';
    for (let i = 0; i < 20 && !there(); i++) {
      if (t.view().step.hands === 'both') t.runner.command('easier');
      else {
        t.wait(SAY_MS + 50);
        if (t.view().step.kind === 'listen') t.runner.skipListening();
        else t.perform();
        t.wait(500);
      }
    }
    expect(t.view().step).toMatchObject({ hands: 'L', kind: 'notes', bars: [1, 4] });
    t.wait(SAY_MS + 50);
    const chord = (...pitches: number[]) => {
      for (const p of pitches) t.press(p);
      for (const p of pitches) t.runner.input({ type: 'noteoff', pitch: p, ms: performance.now(), rawMs: performance.now(), source: 'midi' });
      t.wait(600);
    };
    chord(53, 57, 60);
    chord(53, 57, 60);
    return { ...t, chord };
  };

  it('a forgotten flat is named, on the staff of the hand that plays, and the right key goes on', () => {
    const t = leftHand();
    t.chord(52, 59, 60);
    expect(t.view().slip).toEqual({ played: 59, wanted: 58 });
    expect(t.view().remind).toEqual([10]);
    expect(t.view().wrongNotes).toMatchObject([{ pitch: 59, hand: 'L' }]);
    expect(t.view().beat).toBe(6);
    t.chord(58);
    expect(t.view().beat).toBe(8);
    expect(t.view().slip).toBeUndefined();
    expect(t.view().remind).toEqual([10]);
    t.chord(52, 58, 60);
    t.chord(52, 58, 60);
    expect(t.view().remind).toEqual([]);
  });

  it('a flat forgotten every time does not lock the exercise', () => {
    const t = leftHand();
    for (let i = 0; i < 7 && t.view().phase === 'playing'; i++) t.chord(52, 59, 60);
    expect(t.view().phase).not.toBe('playing');
    expect(t.view().last?.outcome.grade).not.toBe('clean');
  });

  it('goes on with the player, and one slip is one mistake', () => {
    const t = setup();
    t.runner.start();
    t.wait(SAY_MS + 50);
    const chords = groupChords(playableNotes(song).filter((n) => n.measure <= 4));
    chords.forEach((c, i) => {
      for (const n of c) t.press(i === 3 && n.hand === 'R' ? n.pitch + 1 : n.pitch);
      t.wait(400);
    });
    const { counts, outcome } = t.view().last!;
    expect(counts).toMatchObject({ wrong: 1, missed: 0 });
    expect(outcome.grade).not.toBe('lost');
    expect(outcome.notes).toBeGreaterThan(0.85);
  });

  it('ends the exercise when the player slips on the last note and stops', () => {
    const t = setup();
    t.runner.start();
    t.wait(SAY_MS + 50);
    const chords = groupChords(playableNotes(song).filter((n) => n.measure <= 4));
    chords.forEach((c, i) => {
      for (const n of c) t.press(i === chords.length - 1 && n.hand === 'R' ? n.pitch + 1 : n.pitch);
      t.wait(400);
    });
    expect(t.view().phase).toBe('playing');
    t.wait(3200);
    expect(t.view().last?.outcome.grade).toBeDefined();
  });
});

describe('interruptions', () => {
  it('stops playing the example as soon as the player starts', () => {
    const t = setup();
    t.runner.start();
    t.runner.command('show');
    t.wait(SAY_MS + 200);
    expect(t.view().phase).toBe('listening');
    t.press(60);
    t.press(48);
    expect(t.view()).toMatchObject({ phase: 'playing', step: { kind: 'notes', hands: 'both' } });
  });

  const toExample = () => {
    const t = setup();
    t.runner.start();
    t.runner.command('show');
    t.wait(SAY_MS + 200);
    expect(t.view().phase).toBe('listening');
    return t;
  };

  it('skips just the example with any key, and waits for the first note', () => {
    const t = toExample();
    const said = t.said.length;
    t.press(90);
    expect(t.view()).toMatchObject({ phase: 'ready', step: { kind: 'notes', bars: [1, 4], hands: 'both' } });
    t.wait(3000);
    expect(t.view().phase).toBe('ready');
    expect(t.said.length).toBeLessThanOrEqual(said + 1);
    t.perform();
    expect(t.view().last?.outcome.grade).toBe('clean');
  });

  it.each([1, 3])('skips just the example with %i taps on the coach key', (taps) => {
    const t = toExample();
    for (let i = 0; i < taps; i++) {
      t.press(21);
      t.wait(200);
    }
    t.wait(TAP_WINDOW_MS + 100);
    expect(t.view()).toMatchObject({ phase: 'ready', step: { kind: 'notes', bars: [1, 4], hands: 'both' } });
    // later on, the coach key works as usual
    t.press(21);
    t.wait(TAP_WINDOW_MS + 50);
    expect(t.view().step.kind).toBe('listen');
  });

  it('goes straight to the count-in when the exercise has a metronome', () => {
    const t = setup();
    t.runner.start();
    t.runner.command('easier');
    t.runner.command('skip');
    expect(t.view().step.kind).toBe('tempo');
    t.runner.command('show');
    t.wait(SAY_MS + 200);
    t.press(90);
    expect(t.view()).toMatchObject({ phase: 'countin', step: { kind: 'tempo' } });
  });

  it('allows for a player who is always a little late', () => {
    const t = setup();
    t.runner.start();
    t.wait(SAY_MS + 50);
    let seen = 0;
    for (let i = 0; i < 12 && seen < 2; i++) {
      const s = t.view().step;
      if (s.kind !== 'tempo') t.perform();
      else {
        while (t.view().phase !== 'playing') {
          if (t.view().phase === 'ready') t.runner.countMeIn();
          t.wait(10);
        }
        const base = performance.now() + 115;
        const { notes } = demoNotes(song, s, base);
        const len = demoNotes(song, s, 0).endMs;
        for (let k = 0; k < s.reps; k++) for (const n of notes) {
          t.wait(Math.max(0, n.atMs + k * len - performance.now()));
          t.press(n.pitch);
        }
        t.wait(800);
        seen++;
        const late = t.view().last!.counts.late;
        if (seen === 1) expect(late).toBeGreaterThan(0);
        else expect(late).toBe(0);
      }
      t.wait(SAY_MS + 600);
    }
    expect(seen).toBe(2);
  });
});
