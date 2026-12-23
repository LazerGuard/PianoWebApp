// "Use on iPad": the computer shows a QR code, the iPad scans it (or types the code), and both show how the link is doing.
import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { formatCode, getLink, useLink, type LinkState, type ReceiverProblem } from '../../link';
import { isWebMidiSupported } from '../../midi/midiInput';
import { useMidi } from '../../midi/useMidi';
import { navigate, routeHref } from '../app/router';
import { midiStatus } from '../app/status';
import { SyncPanel } from '../sync/SyncPanel';
import { PianoCheck } from './PianoCheck';
import './link.css';

const QrCode = lazy(() => import('./QrCode'));

const PROBLEMS: Record<ReceiverProblem, string> = {
  offline: 'The pairing service cannot be reached. Check that this device is online.',
  'not-found': 'Your computer was not found. Open this site there, choose “Use on iPad”, and check that the code is the same.',
  blocked:
    'Your computer was found, but the two devices could not connect. Put both on the same Wi-Fi, not a guest network, and switch off any VPN or iCloud Private Relay.',
  lost: 'The connection was lost. Check that the computer is awake with this site open.',
};

const linkUrl = (code: string) => `${location.origin}${location.pathname}${routeHref({ page: 'link', code })}`;

export function LinkPage({ code, lastSongId }: { code?: string; lastSongId?: string }) {
  const link = useLink();
  // Arriving from the QR code: connect, and take the code out of the address.
  useEffect(() => {
    if (!code) return;
    getLink().join(code);
    navigate({ page: 'link' }, true);
  }, [code]);
  return (
    <div className="app-page app-settings">
      <h1 className="app-h1">{link.role === 'receiver' || !isWebMidiSupported() ? 'Piano on your computer' : 'Use on iPad'}</h1>
      {link.role === 'host' ? <HostCard link={link} /> : link.role === 'receiver' ? <ReceiverCard link={link} lastSongId={lastSongId} /> : <Choose />}
    </div>
  );
}

function Choose() {
  const canHost = isWebMidiSupported();
  return (
    <>
      <section className="app-card">
        <h2>{canHost ? 'On the computer with the piano' : 'Connect to your computer'}</h2>
        <p>
          Keep the piano plugged into your computer and read from the iPad on the piano. What you play shows up on the iPad straight away, over your
          own Wi-Fi.
        </p>
        {canHost ? (
          <button type="button" className="app-btn app-btn--primary" onClick={() => getLink().share()}>
            Show the pairing code
          </button>
        ) : (
          <>
            <ol className="app-steps">
              <li>On the computer, open this site and choose <strong>Use on iPad</strong>.</li>
              <li>Scan the QR code there with the iPad’s camera, or type the code here.</li>
            </ol>
            <CodeForm />
          </>
        )}
      </section>
      {canHost && (
        <section className="app-card">
          <h2>On the other device</h2>
          <p>Scan the QR code from the computer, or type its code here.</p>
          <CodeForm />
        </section>
      )}
    </>
  );
}

function CodeForm() {
  const [value, setValue] = useState('');
  const [bad, setBad] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBad(!getLink().join(value));
  };
  return (
    <form className="app-row" onSubmit={submit}>
      <label className="app-field">
        <span>Code from the computer</span>
        <input
          className="link-code-input"
          type="text"
          value={value}
          placeholder="ABCD-2345"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={bad}
          onChange={(e) => {
            setValue(e.target.value);
            setBad(false);
          }}
        />
      </label>
      <button type="submit" className="app-btn app-btn--primary link-join">
        Connect
      </button>
      {bad && <p className="app-note app-note--warn" role="alert">The code has 8 letters and digits, like ABCD-2345. It never contains 0, O, 1, I or L.</p>}
    </form>
  );
}

function HostCard({ link }: { link: Extract<LinkState, { role: 'host' }> }) {
  const midi = useMidi();
  const piano = midiStatus(midi);
  return (
    <section className="app-card">
      <h2>Scan this with the iPad’s camera</h2>
      <div className="link-host">
        <Suspense fallback={<div className="link-qr" />}>
          <QrCode text={linkUrl(link.code)} label="QR code that opens this site on the iPad and links it" />
        </Suspense>
        <div>
          <p>
            Or open this site on the iPad, choose <strong>Connect to computer</strong> and type:
          </p>
          <p className="link-code" data-testid="link-code">{formatCode(link.code)}</p>
          <p className={`app-status app-status--${link.devices ? 'ok' : 'idle'}`} role="status" data-testid="host-status">
            <span className="app-midi-dot" aria-hidden />
            {link.elsewhere ? 'Another tab of this site is linked to the iPad' : link.devices ? `${link.devices === 1 ? '1 device' : `${link.devices} devices`} connected` : link.phase === 'ready' ? 'Waiting for the iPad…' : link.phase === 'starting' ? 'Getting ready…' : 'Not reachable yet, trying again…'}
          </p>
          {link.error && <p className="app-note app-note--warn">{link.error}</p>}
          <p className={`app-status app-status--${piano.tone}`}>
            <span className="app-midi-dot" aria-hidden /> {piano.text}
          </p>
        </div>
      </div>
      {piano.tone === 'ok' && <PianoCheck />}
      <SyncPanel />
      <p className="app-muted">
        Leave this site open and the computer awake; any page of the site is fine. You only pair once: next time, just open the site on both.
      </p>
      <div className="app-row">
        <button type="button" className="app-btn" onClick={() => getLink().stop()}>
          Stop sharing
        </button>
        <button type="button" className="app-btn app-btn--quiet" onClick={() => getLink().share(true)}>
          New code
        </button>
      </div>
    </section>
  );
}

function ReceiverCard({ link, lastSongId }: { link: Extract<LinkState, { role: 'receiver' }>; lastSongId?: string }) {
  const midi = useMidi();
  const status = midiStatus(midi);
  const connected = link.phase === 'connected';
  return (
    <section className="app-card">
      <h2>{connected ? 'Connected to your computer' : 'Connecting to your computer…'}</h2>
      <p className={`app-status app-status--${status.tone}`} role="status" data-testid="receiver-status">
        <span className="app-midi-dot" aria-hidden /> {status.text}
      </p>
      {!connected && link.problem && <p className="app-note app-note--warn" data-testid="link-problem">{PROBLEMS[link.problem]}</p>}
      {connected && status.tone === 'ok' && <PianoCheck />}
      {connected && link.rttMs !== undefined && (
        <p className="app-muted">Wi-Fi delay: about {Math.max(1, Math.round(link.rttMs / 2))} ms.</p>
      )}
      {connected && (
        <div className="app-row">
          <a className="app-btn app-btn--primary" href={routeHref({ page: 'practise', songId: lastSongId })}>Start practising</a>
          <a className="app-btn" href={routeHref({ page: 'library' })}>Choose a song</a>
        </div>
      )}
      {connected && <SyncPanel />}
      <p className="app-muted">
        Code {formatCode(link.code)}. This device connects by itself from now on, whenever the site is open on the computer.
      </p>
      <button type="button" className="app-btn" onClick={() => getLink().stop()}>
        {connected ? 'Disconnect' : 'Cancel'}
      </button>
    </section>
  );
}
