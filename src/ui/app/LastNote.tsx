import { useEffect, useState } from 'react';
import { pitchName } from '../../core/music';
import { subscribeNotes } from './data';

const SHOW_MS = 1500;

/** The last note heard since this part of the page appeared, and whether it was just now. */
export function useLastNote(): { name: string; fresh: boolean } | undefined {
  const [note, setNote] = useState<{ name: string; fresh: boolean }>();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribeNotes((n) => {
      setNote({ name: pitchName(n.pitch), fresh: true });
      clearTimeout(timer);
      timer = setTimeout(() => setNote((x) => x && { ...x, fresh: false }), SHOW_MS);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, []);
  return note;
}

/** In the top bar: the key that was just pressed, so it is plain on every page that notes arrive. */
export function LastNote() {
  const note = useLastNote();
  return <span className="app-midi-note" data-testid="last-note">{note?.fresh ? note.name : ''}</span>;
}
