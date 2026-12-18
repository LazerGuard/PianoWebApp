// "Play bar": sounds one measure with a Tone.js PolySynth. Tone is loaded on first use.
import { measureNoteDrafts } from '../../photo/toSong';
import type { StitchedMeasure } from '../../photo/types';

type ToneModule = typeof import('tone');
let tonePromise: Promise<ToneModule> | null = null;
let synth: InstanceType<ToneModule['PolySynth']> | null = null;

export async function playMeasure(sm: StitchedMeasure, bpm: number): Promise<number> {
  tonePromise ??= import('tone');
  const Tone = await tonePromise;
  await Tone.start();
  if (!synth) {
    synth = new Tone.PolySynth(Tone.Synth, { envelope: { attack: 0.005, decay: 0.3, sustain: 0.3, release: 0.6 } }).toDestination();
    synth.volume.value = -8;
  }
  synth.releaseAll();
  const secPerBeat = 60 / Math.max(20, bpm);
  const now = Tone.now() + 0.05;
  let end = 0;
  for (const n of measureNoteDrafts(sm, 0)) {
    if (n.tiedFromPrevious) continue;
    const dur = Math.max(0.05, n.durationBeats * secPerBeat * 0.95);
    synth.triggerAttackRelease(Tone.Frequency(n.pitch, 'midi').toFrequency(), dur, now + n.onsetBeats * secPerBeat);
    end = Math.max(end, (n.onsetBeats + n.durationBeats) * secPerBeat);
  }
  return end;
}

export function stopPlayback(): void {
  synth?.releaseAll();
}
