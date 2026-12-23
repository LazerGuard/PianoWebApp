import { describe, expect, it } from 'vitest';
import type { Session } from '../../core/types';
import { jumpsForSession } from './jumps';
import { parseHash, routeHref } from './router';

describe('hash routes', () => {
  it('parses every page', () => {
    expect(parseHash('')).toEqual({ page: 'library' });
    expect(parseHash('#/library')).toEqual({ page: 'library' });
    expect(parseHash('#/practise/ode-to-joy')).toEqual({ page: 'practise', songId: 'ode-to-joy' });
    expect(parseHash('#/practise/ode-to-joy?bar=5')).toEqual({ page: 'practise', songId: 'ode-to-joy', bar: 5 });
    expect(parseHash('#/practise/x?bar=abc')).toEqual({ page: 'practise', songId: 'x' });
    expect(parseHash('#/progress/a%20b')).toEqual({ page: 'progress', songId: 'a b' });
    expect(parseHash('#/settings')).toEqual({ page: 'settings' });
    expect(parseHash('#/photo')).toEqual({ page: 'photo' });
    expect(parseHash('#/link')).toEqual({ page: 'link' });
    expect(parseHash('#/link/ABCD2345')).toEqual({ page: 'link', code: 'ABCD2345' });
    expect(parseHash('#/nonsense')).toEqual({ page: 'library' });
  });
  it('round-trips', () => {
    for (const h of ['#/library', '#/practise/a%20b?bar=3', '#/progress/s1', '#/settings', '#/photo', '#/practise', '#/link', '#/link/ABCD2345']) {
      expect(routeHref(parseHash(h))).toBe(h);
    }
  });
});

describe('jumpsForSession', () => {
  const session = (loop?: [number, number]): Session => ({
    id: 's', songId: 'x', startedAt: new Date(1000).toISOString(), endedAt: new Date(5000).toISOString(),
    played: [], matches: [], settings: { mode: 'wait', hands: 'both', tempoPct: 100, ...(loop ? { loop } : {}) },
  });
  const log = [
    { wallMs: 500, jump: { atMs: 1, fromMeasure: 4, toMeasure: 1 } },
    { wallMs: 2000, jump: { atMs: 2, fromMeasure: 4, toMeasure: 2 } },
    { wallMs: 3000, jump: { atMs: 3, fromMeasure: 5, toMeasure: 3 } },
    { wallMs: 6000, jump: { atMs: 4, fromMeasure: 4, toMeasure: 1 } },
  ];
  it('keeps the jumps made during the session', () => {
    expect(jumpsForSession(log, session()).map((j) => j.atMs)).toEqual([2, 3]);
  });
  it('drops loop restarts', () => {
    expect(jumpsForSession(log, session([2, 4])).map((j) => j.atMs)).toEqual([3]);
  });
});


describe('practise route with hands', () => {
  it('round-trips bar and hands', () => {
    const href = routeHref({ page: 'practise', songId: 'ode-to-joy', bar: 4, hands: 'R' });
    expect(href).toBe('#/practise/ode-to-joy?bar=4&hands=R');
    expect(parseHash(href)).toMatchObject({ page: 'practise', songId: 'ode-to-joy', bar: 4, hands: 'R' });
  });
});
