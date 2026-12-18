// App shell: top bar, hash routing, global auto-detect banner, and the pages.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { loadSettings } from './core/settings';
import type { PracticeTask, Song } from './core/types';
import { saveSong } from './library/libraryStore';
import { useMidi } from './midi/useMidi';
import { DetectBanner, useAutoDetect } from './ui/detect';
import { shouldAutoOpen } from './ui/detect/autoOpen';
import type { TrackerResult } from './detect/tracker';
import { LibraryScreen } from './ui/library';
import { PhotoImportScreen } from './ui/photo/PhotoImportScreen';
import { dismissWelcome, loadLastSongId, saveLastSongId, subscribeNotes, useSongMap, useSongs, welcomeDismissed } from './ui/app/data';
import { PractisePage } from './ui/app/PractisePage';
import { ProgressPage } from './ui/app/ProgressPage';
import { navigate, routeHref, useRoute } from './ui/app/router';
import { SettingsPage } from './ui/app/SettingsPage';
import { TopBar } from './ui/app/TopBar';
import './ui/app/app.css';

export default function App() {
  const route = useRoute();
  const midi = useMidi();
  const songs = useSongs();
  const songMap = useSongMap(songs);
  const [lastSongId, setLastSongId] = useState(loadLastSongId);
  const [pendingTask, setPendingTask] = useState<PracticeTask>();
  const [welcome, setWelcome] = useState(() => !welcomeDismissed());

  // Computer-keyboard fallback follows the saved setting (on by default).
  useEffect(() => {
    midi.manager.setKeyboardEnabled(loadSettings().keyboardFallback ?? true);
  }, [midi.manager]);

  // Resolve the song for the Practise / Progress pages: URL, else last song, else the first song.
  const wantsSong = route.page === 'practise' || route.page === 'progress';
  const routeSongId = wantsSong ? route.songId : undefined;
  const fallbackId = lastSongId && songMap.has(lastSongId) ? lastSongId : songs?.find((s) => s.id === 'ode-to-joy')?.id ?? songs?.[0]?.id;
  useEffect(() => {
    if (!wantsSong || routeSongId || !songs || !fallbackId) return;
    navigate({ ...route, songId: fallbackId } as typeof route, true);
  }, [wantsSong, routeSongId, songs, fallbackId, route]);
  const song = routeSongId ? songMap.get(routeSongId) : undefined;

  useEffect(() => {
    if (song && song.id !== lastSongId) {
      saveLastSongId(song.id);
      setLastSongId(song.id);
    }
  }, [song, lastSongId]);

  // New page: start at the top (hash navigation keeps the old scroll position otherwise).
  const pageKey = `${route.page}/${routeSongId ?? ''}`;
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pageKey]);

  useEffect(() => {
    const t = song ? `${song.title} – Piano Practice` : 'Piano Practice';
    document.title = t;
  }, [song]);

  // Song detection across the whole library, whenever the player is not on the Practise page.
  const detectOn = !!songs?.length && route.page !== 'practise' && route.page !== 'photo';
  const detect = useAutoDetect(songs ?? EMPTY, subscribeNotes, { enabled: detectOn });
  const detected = detect.result.status === 'tracking' && detect.result.confidence >= 0.25 && !!detect.result.songId;
  const detectedHands = detect.result.hands;
  const practiseAt = useCallback((songId: string, bar: number) => navigate({ page: 'practise', songId, bar, hands: detectedHands }), [detectedHands]);

  // Very confident, unambiguous recognition: open the song at that bar (with an Undo toast).
  const historyRef = useRef<TrackerResult[]>([]);
  const prevHash = useRef('#/library');
  const [toast, setToast] = useState<{ title: string; back: string }>();
  useEffect(() => {
    const res = detect.result;
    const hist = historyRef.current;
    if (hist[hist.length - 1] === res) return;
    const open = detectOn ? shouldAutoOpen(res, hist, { enabled: loadSettings().autoOpenDetected, page: route.page }) : undefined;
    hist.push(res);
    if (hist.length > 8) hist.shift();
    const target = open && songMap.get(open.songId);
    if (open && target) {
      prevHash.current = location.hash || '#/library';
      historyRef.current = [];
      setToast({ title: target.title, back: prevHash.current });
      navigate({ page: 'practise', songId: open.songId, bar: open.bar, hands: open.hands });
    }
  }, [detect.result, detectOn, route.page, songMap]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(undefined), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const goPractise = useCallback((s: Song) => navigate({ page: 'practise', songId: s.id }), []);
  const pickSong = (page: 'practise' | 'progress') => (id: string) => navigate({ page, songId: id });

  let body: ReactNode;
  if (!songs) {
    body = <p className="app-empty">Loading your library…</p>;
  } else if (route.page === 'library') {
    body = <LibraryScreen onPractise={goPractise} onAddFromPhoto={() => navigate({ page: 'photo' })} />;
  } else if (route.page === 'photo') {
    body = (
      <PhotoImportScreen
        onCancel={() => navigate({ page: 'library' })}
        onSaved={(s) =>
          void saveSong(s)
            .then((saved) => navigate({ page: 'practise', songId: saved.id }))
            .catch((e) => alert(`Could not save the song: ${(e as Error).message}`))
        }
      />
    );
  } else if (route.page === 'settings') {
    body = <SettingsPage />;
  } else if (routeSongId && !song) {
    body = (
      <div className="app-page">
        <p className="app-empty">
          This song is not in your library any more. <a href={routeHref({ page: 'library' })}>Choose another in the Library</a>.
        </p>
      </div>
    );
  } else if (route.page === 'practise') {
    body = song ? (
      <PractisePage
        song={song}
        songs={songs}
        bar={route.bar}
        hands={route.hands}
        onPickSong={pickSong('practise')}
        pendingTask={pendingTask}
        onPendingTaskUsed={() => setPendingTask(undefined)}
      />
    ) : (
      <p className="app-empty">Pick a song in the Library to start practising.</p>
    );
  } else {
    body = (
      <ProgressPage
        song={song}
        songs={songs}
        onPickSong={pickSong('progress')}
        onStartTask={(t) => {
          setPendingTask(t);
          navigate({ page: 'practise', songId: t.songId });
        }}
      />
    );
  }

  return (
    <div className="app">
      <TopBar route={route} midi={midi} lastSongId={lastSongId} />
      {(welcome || (detectOn && (route.page === 'library' || detected))) && (
        <div className="app-banners">
          {welcome && (
            <div className="app-welcome" role="note">
              <div>
                <strong>Welcome!</strong> Plug in your piano, pick a song, press <strong>Start</strong>.
                <span className="app-muted">
                  {' '}
                  No piano at hand? Your computer keyboard plays notes too (A S D F… for C D E F…). Or just start playing a piece you know – the
                  app will recognise it.
                </span>
              </div>
              <button
                type="button"
                className="app-btn app-btn--quiet"
                onClick={() => {
                  dismissWelcome();
                  setWelcome(false);
                }}
              >
                Got it
              </button>
            </div>
          )}
          {detectOn && (route.page === 'library' || detected) && <DetectBanner result={detect.result} songs={songMap} onSelect={practiseAt} />}
        </div>
      )}
      {toast && (
        <div className="app-welcome" role="status" aria-live="polite">
          <div>Opened <strong>{toast.title}</strong> — detected from your playing</div>
          <a
            href={toast.back}
            className="app-btn app-btn--quiet"
            onClick={() => setToast(undefined)}
          >
            Undo
          </a>
        </div>
      )}
      <main className="app-main">{body}</main>
    </div>
  );
}

const EMPTY: Song[] = [];
