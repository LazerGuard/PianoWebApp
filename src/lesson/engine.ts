// The lesson coach's decisions. Pure and deterministic: feed it how each exercise went, get the next one.
//
// Order of work for each part of the song (about four bars):
//   right hand notes -> right hand with metronome -> left hand the same -> both hands notes -> both with metronome
// Rungs are skipped when the player does not need them, and every rung can fall back: to the bars that went wrong,
// to a slower tempo, to one hand, to fewer bars, or to listening. Parts are then joined, old ones come back for
// review, and at the end the whole piece alternates with its weakest spots until it goes well at full tempo.
//
// No exercise can trap the player: a rung that will not come after MAX_TRIES is left for later.
import type { HandsSetting, Song } from '../core/types';
import { barsFingerprint, handsIn, inBars, songFingerprint, splitSections, togetherIn } from './sections';
import type { BarScore, LessonCommand, LessonSave, LessonStep, Outcome, Phrase, SectionState, StepKind, StepPurpose } from './types';

export const MIN_TEMPO = 40;
/** One hand alone only has to reach this tempo: hands go together early. */
export const HAND_TEMPO = 60;
/** A part counts as learned at this tempo; the rest comes with the whole piece. */
export const SECTION_TEMPO = 70;
export const TEMPO_UP = 10;
export const TEMPO_UP_EASY = 20;
export const TEMPO_DOWN = 15;
/** Attempts at one rung (or one spot) before the coach moves on and comes back later. */
export const MAX_TRIES = 3;
/** One hand alone is a step on the way, not the goal: fewer attempts. */
export const MAX_TRIES_ALONE = 2;
/** Good enough to go on while learning. Perfection waits for the whole piece: drilling every slip costs more than it gives. */
export const PASS_NOTES = 0.88;
const MAX_SPOT_BARS = 2;
/** Attempts at one spot, hands alone and together. */
const MAX_SPOT_TRIES = 5;
/** Exercises up to this long are played twice in a row: stopping and starting would take longer than the music. */
const LOOP_BARS = 2;
/** The spot must hold at least this share of the mistakes, or the trouble is everywhere. */
const SPOT_SHARE = 0.6;
/** Weak bars worked on between two runs of the whole piece. */
const SPOTS_PER_RUN = 2;
/** A part not played for this many exercises is due for review when the next part starts. */
const REVIEW_AFTER = 6;
/** Exercises spent on one part before the coach goes on: coming back later beats grinding on. */
const SECTION_BUDGET = 14;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round5 = (v: number) => Math.round(v / 5) * 5;
const tempo = (v: number) => clamp(round5(v), MIN_TEMPO, 100);

type Exercise = { kind: Exclude<StepKind, 'listen'>; bars: [number, number]; hands: HandsSetting; tempoPct: number };
type Rung = Exercise & {
  purpose: StepPurpose;
  section: number;
  tries: number;
  oks: number; // "nearly right" results
  listened: boolean;
};
type Spot = Rung & {
  /** Two points finish the spot: a clean go counts two, a nearly right one counts one. */
  points: number;
  /** Attempts so far, also with the other hands setting. */
  total: number;
  /** The hands the spot is about; one hand may be practised first. */
  wanted: HandsSetting;
};

export type LessonEngine = {
  readonly step: LessonStep;
  readonly sections: readonly SectionState[];
  /** The part being worked on (index), or -1 for the whole piece. */
  readonly section: number;
  readonly finished: boolean;
  /** Report the exercise just done (for a listen step: nothing) and get the next one. */
  next(outcome?: Outcome): LessonStep;
  command(c: LessonCommand): LessonStep;
  save(now?: string): LessonSave;
};

export function createLesson(song: Song, saved?: LessonSave): LessonEngine {
  const fingerprint = songFingerprint(song);
  const resume = saved?.version === 1 && saved.fingerprint === fingerprint && saved.sections.some((s) => s.learned) ? saved : undefined;
  const sections: SectionState[] = resume ? structuredClone(resume.sections).map((s) => ({ ...s, lastStep: 0 })) : splitSections(song).map((bars) => ({ bars, learned: false, lastStep: 0 }));
  if (!sections.length) throw new Error('This song has no notes to practise.');
  const prints = sections.map((s) => barsFingerprint(song, s.bars));
  const all: [number, number] = [sections[0].bars[0], sections[sections.length - 1].bars[1]];

  let wholeTempo = resume?.wholeTempo ?? 0;
  let finished = resume?.finished ?? false;
  let id = 0;
  /** Reads both hands together at first sight: later parts start with both hands. */
  let readsBoth = false;
  let rung: Rung;
  let spot = undefined as Spot | undefined;
  /** Spots still to do before the whole piece is played again. */
  let queue: [number, number][] = [];
  /** Exercises spent on the current part. */
  let work = 0;
  /** Mistakes per bar in recent runs with both hands (newest counts most). */
  const weak = new Map<number, number>();
  let step: LessonStep | undefined;

  const both = (bars: [number, number]) => togetherIn(song, bars);
  const mkRung = (purpose: StepPurpose, section: number, e: Exercise): Rung => ({ ...e, purpose, section, tries: 0, oks: 0, listened: false });
  const active = (): Rung => spot ?? rung;
  const isAlone = (e: Exercise) => e.hands !== 'both' && handsIn(song, e.bars).length === 2;
  const maxTries = (e: Exercise) => (isAlone(e) ? MAX_TRIES_ALONE : MAX_TRIES);
  const repsOf = (e: Exercise) => (e.bars[1] - e.bars[0] < LOOP_BARS ? 2 : 1);
  const emit = (e: Exercise, purpose: StepPurpose, say: Phrase[], kind: StepKind = e.kind): LessonStep =>
    (step = { id: ++id, kind, purpose, bars: e.bars, hands: e.hands, tempoPct: e.tempoPct, reps: kind === 'listen' ? 1 : repsOf(e), say });

  /** "Right hand, at your own pace. Bars 5 to 8.": only what is different from the exercise before, to keep the talking short. */
  const describe = (e: Exercise): Phrase[] => {
    const p: LessonStep | undefined = step;
    const hand = e.hands === 'both' ? 'both' : e.hands === 'R' ? 'right' : 'left';
    const out: Phrase[] = [];
    const same = p?.hands === e.hands && p.kind === e.kind;
    if (!same) out.push({ id: `${hand}-${e.kind}` });
    const whole = e.bars[0] === all[0] && e.bars[1] === all[1] && sections.length > 1; // announced as "the whole piece"
    if (!whole && (p?.bars[0] !== e.bars[0] || p.bars[1] !== e.bars[1])) out.push({ id: 'bars', bars: e.bars });
    if (repsOf(e) > 1 && (!p || p.reps !== 2 || p.bars[0] !== e.bars[0] || p.bars[1] !== e.bars[1])) out.push({ id: 'twice' });
    return out;
  };
  const play = (say: Phrase[] = []) => {
    const a = active();
    return emit(a, a.purpose, [...say, ...describe(a)]);
  };
  /** The coach plays the bars by itself only once, unless the player asks: having to stop and listen gets in the way. */
  const heard = new Set<number>();
  const allHeard = ([from, to]: [number, number]) => {
    for (let m = from; m <= to; m++) if (!heard.has(m)) return false;
    return true;
  };
  const listen = (say: Phrase[]) => {
    const a = active();
    for (let m = a.bars[0]; m <= a.bars[1]; m++) heard.add(m);
    a.listened = true;
    return emit({ ...a, tempoPct: a.kind === 'tempo' ? a.tempoPct : tempo(Math.max(60, a.tempoPct)) }, a.purpose, [...say, { id: 'listen' }], 'listen');
  };

  // ---- where the work goes next

  const unlearned = () => sections.findIndex((s) => !s.learned);
  const startSection = (i: number, say: Phrase[]): LessonStep => {
    spot = undefined;
    work = 0;
    const bars = sections[i].bars;
    const hands = both(bars);
    if (hands !== 'both') rung = mkRung('learn', i, { kind: 'notes', bars, hands, tempoPct: 60 });
    else if (i === 0 && !resume) rung = mkRung('try', i, { kind: 'notes', bars, hands, tempoPct: 60 });
    else rung = mkRung(readsBoth ? 'try' : 'learn', i, { kind: 'notes', bars, hands: readsBoth ? 'both' : 'R', tempoPct: 60 });
    return play(say);
  };
  const startWhole = (say: Phrase[], t = tempo(clamp(wholeTempo + TEMPO_UP, 70, 100))): LessonStep => {
    spot = undefined;
    rung = mkRung('whole', -1, { kind: 'tempo', bars: all, hands: both(all), tempoPct: t });
    return play(say);
  };
  /** After a part is learned: the same part elsewhere is ticked off, then join, review, the next part or the whole piece. */
  const sectionDone = (say: Phrase[]): LessonStep => {
    const i = rung.section;
    sections[i].learned = true;
    sections.forEach((s, k) => {
      if (k !== i && prints[k] === prints[i] && !s.learned) {
        s.learned = true;
        s.weak = sections[i].weak;
        s.lastStep = id;
      }
    });
    if (i > 0 && sections[i - 1].learned) {
      const bars: [number, number] = [sections[i - 1].bars[0], sections[i].bars[1]];
      spot = undefined;
      rung = mkRung('join', i, { kind: 'tempo', bars, hands: both(bars), tempoPct: SECTION_TEMPO });
      return play([...say, { id: 'join' }]);
    }
    return afterJoin(say);
  };
  const afterJoin = (say: Phrase[]): LessonStep => {
    const n = unlearned();
    if (n < 0) return startWhole([...say, { id: 'whole' }]);
    // the old part that has waited longest, a weak one first
    const due = sections
      .map((s, k) => ({ s, k }))
      .filter(({ s, k }) => s.learned && k < rung.section - 1 && id - s.lastStep >= REVIEW_AFTER)
      .sort((a, b) => Number(!!b.s.weak) - Number(!!a.s.weak) || a.s.lastStep - b.s.lastStep)[0];
    if (due && rung.purpose !== 'review') {
      spot = undefined;
      rung = mkRung('review', due.k, { kind: 'tempo', bars: due.s.bars, hands: both(due.s.bars), tempoPct: due.s.weak ? 60 : 80 });
      return play([...say, { id: 'review' }]);
    }
    return startSection(n, [...say, { id: 'next-part' }]);
  };

  const leave = (say: Phrase[]): LessonStep => {
    sections[rung.section].weak = true;
    return sectionDone([...say, { id: 'later' }]);
  };

  /** The rung was passed (or left for later). */
  const advance = (o: Outcome | undefined, say: Phrase[], gaveUp = false): LessonStep => {
    const r = rung;
    const s = sections[r.section];
    const go = (e: Partial<Exercise>, purpose: StepPurpose = 'learn', extra: Phrase[] = []) => {
      rung = mkRung(purpose, r.section, { kind: r.kind, bars: r.bars, hands: r.hands, tempoPct: r.tempoPct, ...e });
      return play([...say, ...extra]);
    };
    switch (r.purpose) {
      case 'try':
      case 'learn': {
        const alone = isAlone(r);
        const pace = o?.pacePct ?? 50;
        if (r.kind === 'notes') {
          // Played at sight, nearly at tempo: the player knows this piece.
          if (r.purpose === 'try' && r.section === 0 && !resume && !gaveUp && o?.grade === 'clean' && pace >= 70 && sections.length > 1) return startWhole([{ id: 'know-it' }], tempo(Math.min(pace, 90)));
          // One hand that is right and already fluent does not need the metronome too.
          if (alone && !gaveUp && o?.grade === 'clean' && pace >= HAND_TEMPO) return r.hands === 'R' ? go({ hands: 'L' }) : go({ hands: 'both' });
          return go({ kind: 'tempo', tempoPct: alone ? tempo(clamp(pace, MIN_TEMPO, HAND_TEMPO)) : tempo(clamp(pace, MIN_TEMPO, SECTION_TEMPO)) });
        }
        const target = alone ? HAND_TEMPO : SECTION_TEMPO;
        if (!gaveUp && r.tempoPct < target) {
          const easy = o?.grade === 'clean' && o.notes >= 0.99 && (o.timing ?? 1) >= 0.9;
          return go({ tempoPct: Math.min(target, r.tempoPct + (easy ? TEMPO_UP_EASY : TEMPO_UP)) }, 'learn', [{ id: 'faster' }]);
        }
        if (alone && r.hands === 'R') return go({ kind: 'notes', hands: 'L', tempoPct: 60 });
        if (alone) return go({ kind: 'notes', hands: 'both', tempoPct: 60 });
        s.weak = gaveUp;
        return sectionDone(say);
      }
      case 'join':
        return afterJoin(say);
      case 'review':
        s.weak = gaveUp;
        return afterJoin(say);
      default: {
        // whole piece
        if (!gaveUp) wholeTempo = Math.max(wholeTempo, r.tempoPct);
        for (const x of sections) x.learned = true;
        if (!gaveUp && r.tempoPct >= 100) {
          const first = !finished;
          finished = true;
          return startWhole([...say, { id: first ? 'finished' : 'whole-again' }], 100);
        }
        return startWhole([...say, { id: gaveUp ? 'whole-again' : 'faster' }], tempo(r.tempoPct + (gaveUp ? 0 : TEMPO_UP)));
      }
    }
  };

  // ---- working on a few bars

  /** The one or two neighbouring bars with most of the mistakes, if there is such a place. */
  const worstBars = (bars: BarScore[], range: [number, number], share = SPOT_SHARE): BarScore[] | undefined => {
    if (range[1] - range[0] + 1 <= MAX_SPOT_BARS) return undefined;
    const total = bars.reduce((a, b) => a + b.errors, 0);
    if (total < 1) return undefined;
    let best: BarScore[] | undefined;
    const sum = (bs: BarScore[]) => bs.reduce((a, b) => a + b.errors, 0);
    for (let i = 0; i < bars.length; i++) {
      const w = bars.slice(i, i + MAX_SPOT_BARS).filter((b) => b.bar - bars[i].bar < MAX_SPOT_BARS);
      if (!best || sum(w) > sum(best) + 1e-9) best = w;
    }
    return best && sum(best) / total >= share ? best : undefined;
  };
  /** The bar before leads in: the way into a hard bar is often what makes it hard. From the first bar, on into the next. */
  const withLeadIn = ([from, to]: [number, number], hands: HandsSetting): [number, number] => {
    const has = (m: number) => m >= all[0] && m <= all[1] && handsIn(song, [m, m]).some((h) => hands === 'both' || h === hands);
    return has(from - 1) ? [from - 1, to] : from === to && has(to + 1) ? [from, to + 1] : [from, to];
  };
  /** The part of `worst` where something went wrong, with its lead-in. */
  const spotBars = (worst: BarScore[], hands: HandsSetting): [number, number] => {
    const bad = worst.filter((b) => b.errors > 0);
    return withLeadIn([bad[0].bar, bad[bad.length - 1].bar], hands);
  };
  const startSpot = (bars: [number, number], e: Exercise, scores: BarScore[], say: Phrase[]): LessonStep => {
    const l = scores.reduce((a, b) => a + b.errorsL, 0);
    const r = scores.reduce((a, b) => a + b.errorsR, 0);
    const two = e.hands === 'both' && handsIn(song, bars).length === 2;
    // mistakes mostly in one hand: that hand first
    const hands: HandsSetting = !two ? (e.hands === 'both' ? both(bars) : e.hands) : l + r >= 2 && r >= 0.75 * (l + r) ? 'R' : l + r >= 2 && l >= 0.75 * (l + r) ? 'L' : 'both';
    spot = undefined;
    spot = {
      ...mkRung('spot', rung.section, { kind: e.kind, bars, hands, tempoPct: e.kind === 'tempo' ? tempo(e.tempoPct - TEMPO_DOWN) : e.tempoPct }),
      points: 0, total: (spot as Spot | undefined)?.total ?? 0, wanted: two ? 'both' : hands,
    };
    return play([...say, { id: hands === 'R' && two ? 'shaky-right' : hands === 'L' && two ? 'shaky-left' : 'shaky' }]);
  };
  const spotDone = (say: Phrase[], gaveUp = false): LessonStep => {
    const s = spot!;
    if (!gaveUp && s.hands !== s.wanted && s.total < MAX_SPOT_TRIES) {
      spot = { ...s, hands: s.wanted, points: 0, oks: 0, listened: false };
      return play([{ id: 'back-together' }]);
    }
    for (let m = s.bars[0]; m <= s.bars[1]; m++) weak.set(m, (weak.get(m) ?? 0) * 0.3);
    spot = undefined;
    if (rung.purpose === 'whole') return queue.length ? nextQueued(say) : startWhole([...say, { id: 'whole-again' }], rung.tempoPct);
    if (rung.purpose === 'learn' && rung.hands === both(rung.bars) && work >= SECTION_BUDGET) return leave(say);
    if (rung.tries >= maxTries(rung)) return advance(undefined, [...say, { id: 'later' }], true);
    return play([...say, { id: 'back-to-section' }]);
  };
  const nextQueued = (say: Phrase[]): LessonStep => {
    const bars = queue.shift()!;
    return startSpot(bars, { ...rung, hands: both(bars) }, [], say);
  };

  /** Make the current exercise easier: slower, then without metronome, then one hand, then fewer bars. */
  const ease = (o: Outcome | undefined): Phrase[] => {
    const a = active();
    a.oks = 0;
    if (a.kind === 'tempo') {
      if (a.tempoPct > MIN_TEMPO) {
        a.tempoPct = tempo(a.tempoPct - TEMPO_DOWN);
        return [{ id: 'slower' }];
      }
      if (a.purpose === 'whole') return [{ id: 'again' }];
      a.kind = 'notes';
      return [{ id: 'own-pace' }];
    }
    if (a.hands === 'both' && handsIn(song, a.bars).length === 2) {
      const l = o?.bars.reduce((x, b) => x + b.errorsL, 0) ?? 0;
      const r = o?.bars.reduce((x, b) => x + b.errorsR, 0) ?? 0;
      if (spot && (spot as Spot).total >= 3) return [{ id: 'again' }]; // one hand was tried already: stay with both
      if (spot) a.hands = l > r ? 'L' : 'R';
      else if (a.purpose === 'try') Object.assign(a, { hands: 'R', purpose: 'learn', tries: 0 });
      else spot = { ...mkRung('spot', a.section, { ...a, hands: l > r ? 'L' : 'R' }), points: 0, total: (spot as Spot | undefined)?.total ?? 0, wanted: 'both' };
      return [{ id: 'one-hand' }];
    }
    const [from, to] = a.bars;
    if (to > from) {
      const worst = o ? worstBars(o.bars, a.bars, 0) : undefined;
      const size = Math.ceil((to - from + 1) / 2);
      const start = clamp(worst && size > 1 ? spotBars(worst, a.hands)[0] : (worst?.[0]?.bar ?? from), from, to - size + 1);
      const bars: [number, number] = [start, start + size - 1];
      if (handsIn(song, bars).some((h) => a.hands === 'both' || h === a.hands)) {
        spot = { ...mkRung('spot', a.section, { ...a, bars }), points: 0, total: (spot as Spot | undefined)?.total ?? 0, wanted: spot?.wanted ?? a.hands };
        return [{ id: 'smaller' }];
      }
    }
    return [{ id: 'again' }];
  };

  const remember = (o: Outcome) => {
    for (const s of sections) if (o.bars.some((b) => inBars(b.bar, s.bars))) s.lastStep = id;
    if (isAlone(step as Exercise)) return;
    for (const b of o.bars) if (b.expected) weak.set(b.bar, 0.4 * (weak.get(b.bar) ?? 0) + (0.6 * b.errors) / b.expected);
  };

  const afterWhole = (o: Outcome): LessonStep => {
    if (o.grade === 'clean' || (o.grade === 'ok' && (rung.oks >= 2 || (rung.tempoPct < 100 && (o.notes >= PASS_NOTES + 0.03 || rung.oks >= 1))))) return advance(o, [{ id: 'great' }]);
    // Stopped in a part that was never learned (the player knew only the beginning): learn it now.
    const at = o.stoppedAt;
    if (at !== undefined) {
      const k = sections.findIndex((s) => inBars(at, s.bars));
      if (k >= 0 && !sections[k].learned) {
        sections.forEach((s, i) => {
          if (i < k) s.learned = true;
        });
        return startSection(k, [{ id: 'stopped' }]);
      }
    } else for (const s of sections) s.learned = true;
    if (o.grade === 'ok') rung.oks++;
    else rung.oks = 0;
    if (o.grade === 'lost') rung.tempoPct = tempo(rung.tempoPct - TEMPO_DOWN);
    const ranked = [...weak].filter(([, w]) => w > 0.12).sort((a, b) => b[1] - a[1]);
    if (at !== undefined) ranked.unshift([at, 1]);
    queue = [];
    for (const [m] of ranked) {
      if (queue.length >= SPOTS_PER_RUN) break;
      if (queue.some((q) => m >= q[0] - 1 && m <= q[1] + 1)) continue;
      queue.push(withLeadIn([m, m], 'both'));
    }
    if (!queue.length) return play([{ id: 'whole-again' }]);
    return nextQueued([]);
  };

  const next = (o?: Outcome): LessonStep => {
    if (step?.kind === 'listen' || !o) return play([{ id: 'your-turn' }]);
    remember(o);
    const a = active();
    a.tries++;
    work++;
    // Asked for one hand, played both: that counts for both.
    if (o.bothHands && isAlone(a) && (o.grade === 'clean' || o.grade === 'ok')) {
      readsBoth = true;
      a.hands = 'both';
      return spot ? spotDone([{ id: 'both-already' }]) : advance(o, [{ id: 'both-already' }]);
    }
    if (a.purpose === 'whole') return afterWhole(o);

    if (spot) {
      spot.points += o.grade === 'clean' ? 2 : o.grade === 'ok' ? 1 : 0;
      if (spot.points >= 2) return spotDone([{ id: 'good' }]);
      if (++spot.total >= MAX_SPOT_TRIES) return spotDone([{ id: 'later' }], true);
    } else {
      const inTime = (o.timing ?? 1) >= 0.5;
      if (o.grade === 'clean' || (o.grade === 'ok' && inTime && (o.notes >= PASS_NOTES || a.oks >= 1))) return advance(o, [{ id: o.grade === 'clean' ? 'great' : 'good' }]);
      // first look at a part: this only shows where to begin
      if (a.purpose === 'try' && o.grade !== 'ok') {
        readsBoth = false;
        const say = ease(o);
        return o.grade === 'lost' ? listen(say) : play(say); // new to the player: hear it first
      }
      if (a.tries >= maxTries(a)) return advance(o, [{ id: 'later' }], true);
    }
    if (o.grade === 'ok') {
      a.oks++;
      return play([{ id: 'almost' }, { id: 'again' }]);
    }
    a.oks = 0;
    if (o.grade === 'lost') {
      const say = ease(o);
      return active().listened || allHeard(active().bars) ? play(say) : listen(say);
    }
    const worst = spot ? undefined : worstBars(o.bars, a.bars);
    if (worst) return startSpot(spotBars(worst, a.hands), a, worst, []);
    return play(ease(o));
  };

  const command = (c: LessonCommand): LessonStep => {
    if (c === 'show') return listen([]);
    if (c === 'easier') return play(ease(undefined));
    if (spot) return spotDone([{ id: 'skip' }], true);
    if (rung.purpose === 'whole') return startWhole([{ id: 'skip' }], tempo(rung.tempoPct + TEMPO_UP));
    // moving on is the player saying "I can do this": one rung up, not marked as weak
    return advance(undefined, [{ id: 'skip' }]);
  };

  if (resume) {
    const n = unlearned();
    // First, what was learned last time: it shows what has stuck.
    const last = n < 0 ? sections.length - 1 : n - 1;
    if (n < 0) startWhole([{ id: 'welcome-back' }], tempo(Math.max(70, wholeTempo - TEMPO_UP)));
    else if (last < 0) startSection(n, [{ id: 'welcome-back' }]);
    else {
      rung = mkRung('review', last, { kind: 'tempo', bars: sections[last].bars, hands: both(sections[last].bars), tempoPct: 70 });
      play([{ id: 'welcome-back' }]);
    }
  } else startSection(0, [{ id: 'welcome' }]);

  return {
    get step() { return step!; },
    get sections() { return sections; },
    get section() { return rung.section; },
    get finished() { return finished; },
    next(o) {
      const wasTry = rung.purpose === 'try' && !spot && !!o;
      if (wasTry && (o.grade === 'clean' || o.grade === 'ok')) readsBoth = true;
      return next(o);
    },
    command,
    save: (now = new Date().toISOString()) => ({ songId: song.id, version: 1, fingerprint, sections: structuredClone(sections), wholeTempo, finished, updatedAt: now }),
  };
}
