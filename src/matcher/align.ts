// Finds where a player is who did not stop at a mistake. In wait mode the cursor stays at the missed chord; the notes
// played since then tell whether the player stayed too, went on, or went back to try again.

/** A way to read the notes: where the player is now, and which note was meant for which chord. */
export type Reading = {
  chord: number;
  /** Pitches of `chord` played so far. */
  got: ReadonlySet<number>;
  cost: number;
  /** Wrong notes are left out. */
  placed: readonly { chord: number; note: number }[];
};

const WRONG = 1;
/** A key of this chord once more. */
const AGAIN = 0.5;
/** For each note left out when going on to a later chord, up to LEFT_OUT_MAX for one chord. */
const LEFT_OUT = 0.5;
const LEFT_OUT_MAX = 1.5;
const GO_BACK = 1;
const MAX_AHEAD = 4;
const KEEP = 60;

/** `pitchesOf`: the pitches of a chord, or undefined past the end. */
export type PitchesOf = (chord: number) => ReadonlySet<number> | undefined;

/** All sensible readings after one more note, the likeliest first. `first`: the player can go back to here. */
export function readNote(pitchesOf: PitchesOf, before: readonly Reading[], pitch: number, note: number, first: number): Reading[] {
  const next = new Map<string, Reading>();
  const add = (r: Reading) => {
    const key = `${r.chord}:${[...r.got].sort().join()}`;
    const old = next.get(key);
    if (!old || r.cost < old.cost) next.set(key, r);
  };
  for (const r of before) {
    const here = pitchesOf(r.chord);
    if (!here) continue;
    const hit = (chord: number, got: ReadonlySet<number>, cost: number) => add({ chord, got: new Set([...got, pitch]), cost, placed: [...r.placed, { chord, note }] });
    if (here.has(pitch) && !r.got.has(pitch)) hit(r.chord, r.got, r.cost);
    else add({ ...r, cost: r.cost + (here.has(pitch) ? AGAIN : WRONG) });
    let cost = r.cost + Math.min(LEFT_OUT_MAX, (here.size - r.got.size) * LEFT_OUT);
    for (let k = r.chord + 1; k <= r.chord + MAX_AHEAD; k++) {
      const there = pitchesOf(k);
      if (!there) break;
      if (there.has(pitch)) hit(k, new Set(), cost);
      cost += Math.min(LEFT_OUT_MAX, there.size * LEFT_OUT);
    }
    for (let k = first; k < r.chord; k++) if (pitchesOf(k)?.has(pitch)) hit(k, new Set(), r.cost + GO_BACK);
  }
  return [...next.values()].sort((a, b) => a.cost - b.cost).slice(0, KEEP);
}
