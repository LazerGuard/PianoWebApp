// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { songFromText } from '../../core/music';
import { SongPreview } from './SongPreview';

const sound = vi.hoisted(() => ({ state: 'running', allow: [] as (() => void)[], playing: 0, played: 0 }));
vi.mock('../practice/metronome', () => ({
  getAudioContext: () => ({
    get state() { return sound.state; },
    resume: () => new Promise<void>((r) => sound.allow.push(r)),
  }),
}));
vi.mock('../lesson/pianoSound', () => ({
  playPiano: () => {
    sound.playing++;
    sound.played++;
    return () => { sound.playing--; };
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const song = (id: string) => songFromText({ id, title: id, bpm: 60, right: Array(8).fill('C4:1 D4:1 E4:1 F4:1').join(' | ') });
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function mouse(el: Element, type: string, to: Element | null = null) {
  const e = new MouseEvent(type, { bubbles: true, relatedTarget: to });
  Object.defineProperties(e, { pointerType: { value: 'mouse' }, movementX: { value: 3 }, movementY: { value: 0 } });
  act(() => void el.dispatchEvent(e));
}

describe('SongPreview', () => {
  let el: HTMLElement;
  let root: Root;
  const strip = (i = 0) => el.querySelectorAll('.lib-strip')[i];
  const button = (i = 0) => el.querySelectorAll<HTMLElement>('.lib-play')[i];
  const click = async (x: Element) => { act(() => void x.dispatchEvent(new MouseEvent('click', { bubbles: true }))); await wait(0); };
  const on = () => [...el.querySelectorAll('.lib-preview')].map((p) => p.classList.contains('lib-preview--on'));
  const leave = (x: Element) => mouse(x, 'pointerout', document.body);

  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(sound, { state: 'running', allow: [], playing: 0, played: 0 });
    el = document.body.appendChild(document.createElement('div'));
    root = createRoot(el);
    act(() => root.render(<><SongPreview song={song('a')} /><SongPreview song={song('b')} /></>));
  });
  afterEach(() => {
    act(() => root.unmount());
    expect(sound.playing).toBe(0);
    el.remove();
    vi.useRealTimers();
  });

  it('plays one song at a time, and a click stops it', async () => {
    await click(strip(0));
    expect(on()).toEqual([true, false]);
    await click(button(1));
    expect(on()).toEqual([false, true]);
    await click(strip(1));
    expect(on()).toEqual([false, false]);
    expect(sound.playing).toBe(0);
  });

  it('stops by itself at the end of the song', async () => {
    await click(strip());
    await wait(31_000);
    expect(on()[0]).toBe(true);
    await wait(3_000);
    expect(on()[0]).toBe(false);
  });

  it('plays while the mouse rests on the notes; a click there keeps it playing', async () => {
    mouse(strip(), 'pointermove');
    await wait(300);
    expect(on()[0]).toBe(false);
    await wait(300);
    expect(on()[0]).toBe(true);
    leave(strip());
    expect(on()[0]).toBe(false);

    mouse(strip(), 'pointermove');
    await wait(600);
    await click(strip());
    leave(strip());
    expect(on()[0]).toBe(true);
  });

  it('the button stops at the first click, and resting on it starts nothing', async () => {
    mouse(button(), 'pointermove');
    await wait(600);
    expect(on()[0]).toBe(false);
    mouse(strip(), 'pointermove');
    await wait(600);
    await click(button());
    expect(on()[0]).toBe(false);
  });

  it('lets go when the user drags the notes with a finger, but not when the page is scrolled', async () => {
    const touch = (type: string, x: number, y: number) => {
      const e = new Event(type, { bubbles: true });
      Object.defineProperty(e, 'touches', { value: [{ clientX: x, clientY: y }] });
      act(() => void strip().dispatchEvent(e));
    };
    await click(strip());
    touch('touchstart', 100, 100);
    touch('touchmove', 97, 60);
    expect(on()[0]).toBe(true);
    touch('touchmove', 60, 60);
    touch('touchmove', 50, 95);
    expect(on()[0]).toBe(false);
  });

  it('asks for a click when the browser allows no sound yet', async () => {
    sound.state = 'suspended';
    mouse(strip(), 'pointermove');
    await wait(1600);
    expect(el.textContent).toContain('Click to hear it');
    leave(strip());
    expect(el.textContent).not.toContain('Click to hear it');
  });

  it('stays silent when sound is allowed after the mouse has left again', async () => {
    sound.state = 'suspended';
    for (let i = 0; i < 2; i++) {
      mouse(strip(), 'pointermove');
      await wait(700);
      leave(strip());
    }
    sound.state = 'running';
    sound.allow.forEach((f) => f());
    await wait(3000);
    expect(sound.played).toBe(0);
    expect(on()[0]).toBe(false);
    expect(el.textContent).not.toContain('Click to hear it');
  });
});
