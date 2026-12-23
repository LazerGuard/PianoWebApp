import type { LinkState } from '../../link';
import type { MidiSnapshot } from '../../midi/midiInput';
import type { Route } from './router';
import { LastNote } from './LastNote';
import { routeHref } from './router';
import { getMidi } from '../../midi';
import { canConnect, canReconnect, midiStatus } from './status';

type Props = { route: Route; midi: MidiSnapshot; link: LinkState; lastSongId?: string };

const NAV: { page: Route['page']; label: string }[] = [
  { page: 'library', label: 'Library' },
  { page: 'practise', label: 'Practise' },
  { page: 'progress', label: 'Tasks & progress' },
  { page: 'settings', label: 'Settings' },
];

export function TopBar({ route, midi, link, lastSongId }: Props) {
  const status = midiStatus(midi);
  const current = route.page === 'photo' ? 'library' : route.page === 'lesson' ? 'practise' : route.page;
  return (
    <header className="app-top">
      <a className="app-brand" href={routeHref({ page: 'library' })}>
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
          <rect x="2" y="4" width="20" height="16" rx="3" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <path d="M8 4v16M12 4v16M16 4v16" stroke="currentColor" strokeWidth="1.4" />
          <rect x="6.6" y="4" width="2.8" height="9" rx="0.6" fill="currentColor" />
          <rect x="14.6" y="4" width="2.8" height="9" rx="0.6" fill="currentColor" />
        </svg>
        <span>Piano Practice</span>
      </a>
      <nav className="app-nav" aria-label="Main">
        {NAV.map((n) => {
          const href =
            n.page === 'practise' || n.page === 'progress'
              ? routeHref({ page: n.page, songId: lastSongId })
              : routeHref({ page: n.page } as Route);
          return (
            <a key={n.page} href={href} className={current === n.page ? 'active' : undefined} aria-current={current === n.page ? 'page' : undefined}>
              {n.label}
            </a>
          );
        })}
      </nav>
      {link.role !== 'receiver' && (
        <a className={`app-ipad ${current === 'link' ? 'active' : ''}`} href={routeHref({ page: 'link' })} aria-current={current === 'link' ? 'page' : undefined} data-testid="ipad-link">
          {link.role === 'host' && link.devices > 0 && <span className="app-midi-dot app-midi-dot--ok" aria-hidden />}
          {link.role === 'host' && link.devices > 0 ? 'iPad connected' : midi.status === 'unsupported' ? 'Connect to computer' : 'Use on iPad'}
        </a>
      )}
      <a className={`app-midi app-midi--${status.tone}`} href={routeHref({ page: midi.remote ? 'link' : 'settings' })} title={status.title ?? 'MIDI settings'} data-testid="midi-status">
        <span className="app-midi-dot" aria-hidden />
        <span className="app-midi-text">{status.text}</span>
        {status.tone === 'ok' && <LastNote />}
      </a>
      {canConnect(midi) && (
        <button type="button" className="app-btn app-btn--primary app-connect" onClick={() => void getMidi().init()} data-testid="connect-piano">
          Connect piano
        </button>
      )}
      {canReconnect(midi) && (
        <button type="button" className="app-btn app-connect" onClick={() => void getMidi().reconnect()} data-testid="reconnect-piano-top" title={midi.deviceHint}>
          Reconnect
        </button>
      )}
    </header>
  );
}
