// "Is the piano really heard?": the browser can call a piano connected that has stopped sending, so show the notes themselves.
import { useEffect, useState } from 'react';
import { getLink } from '../../link';
import { getMidi } from '../../midi/midiInput';
import { useMidi } from '../../midi/useMidi';
import { useLastNote } from '../app/LastNote';

export function PianoCheck() {
  const midi = useMidi();
  const note = useLastNote();
  const [asked, setAsked] = useState(false);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (!asked) return;
    const t = setTimeout(() => setAsked(false), 3000);
    return () => clearTimeout(t);
  }, [asked]);
  const remote = midi.remote !== undefined;
  return (
    <div className="link-check" data-testid="piano-check">
      <span role="status">
        {note ? <>Last note heard: <strong>{note.name}</strong></> : 'Press a key on the piano: its name appears here.'}
      </span>
      <button
        type="button"
        className="app-btn"
        disabled={asked || (remote && midi.remote?.state !== 'connected')}
        onClick={() => {
          setAsked(true);
          setTried(true);
          if (remote) getLink().reconnectPiano();
          else void getMidi().reconnect();
        }}
      >
        {asked ? 'Reconnecting…' : 'No notes? Reconnect piano'}
      </button>
      {tried && !asked && !note && (
        <p className="app-muted">
          Still no notes? On the computer, quit the browser completely (all windows) and open this site again with the piano switched on. Firefox in particular
          can lose a piano that went to sleep until it is restarted.
        </p>
      )}
    </div>
  );
}
