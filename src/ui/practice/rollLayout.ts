// Piano roll geometry and judgement colours (shared by the roll and the notation view).
import type { MatchResultKind } from '../../core/types';

export const LOW = 21;
export const HIGH = 108;
const BLACK = new Set([1, 3, 6, 8, 10]);
const isBlack = (p: number) => BLACK.has(p % 12);

export const HAND_COLOURS = { R: '#3b82f6', L: '#a855f7' } as const;
/** Judgement colours on white paper (all at least 4.5:1). */
export const STATUS_COLOURS: Record<MatchResultKind, string> = {
  correct: '#15803d',
  early: '#b45309',
  late: '#b45309',
  wrong: '#dc2626',
  missed: '#dc2626',
  extra: '#dc2626',
};
/** Lighter variants for the dark piano roll. */
export const STATUS_COLOURS_DARK: Record<MatchResultKind, string> = {
  correct: '#4ade80',
  early: '#fbbf24',
  late: '#fbbf24',
  wrong: '#f87171',
  missed: '#f87171',
  extra: '#f87171',
};

export type KeyGeom = { x: number; w: number; black: boolean };

/** Horizontal layout of the 88 keys for a given width. */
export function keyboardLayout(width: number): KeyGeom[] {
  const whites = [];
  for (let p = LOW; p <= HIGH; p++) if (!isBlack(p)) whites.push(p);
  const ww = width / whites.length;
  const geom: KeyGeom[] = [];
  let wi = 0;
  for (let p = LOW; p <= HIGH; p++) {
    if (!isBlack(p)) {
      geom[p] = { x: wi * ww, w: ww, black: false };
      wi++;
    } else {
      const bw = ww * 0.6;
      geom[p] = { x: wi * ww - bw / 2, w: bw, black: true };
    }
  }
  return geom;
}

