// App shell: top bar, hash routing, global auto-detect banner, and the pages.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { getActiveTab } from './core/activeTab';
import { loadSettings } from './core/settings';
import type { PlayedNote, PracticeTask, Song } from './core/types';
import { refreshTasksAfterSession } from './coach/store';
import { saveSong } from './library/libraryStore';
import { recoverSessions } from './matcher/session';
import { getLink, useLink, useSync } from './link';
import { useMidi } from './midi/useMidi';
import { DetectBanner, useAutoDetect } from './ui/detect';
import { nextSuppression, shouldAutoOpen, type UndoSuppression } from './ui/detect/autoOpen';
import type { TrackerResult } from './detect/tracker';
import { LibraryScreen } from './ui/library';
import { LessonPage } from './ui/lesson/LessonPage';
import { LinkPage } from './ui/link/LinkPage';
import { PhotoImportScreen } from './ui/photo/PhotoImportScreen';
import { dismissWelcome, loadLastSongId, saveLastSongId, subscribeNotes, useSongMap, useSongs, welcomeDismissed } from './ui/app/data';
import { PractisePage } from './ui/app/PractisePage';
import { ProgressPage } from './ui/app/ProgressPage';
import { carryNotes } from './ui/practice/carryOver';
import { navigate, parseHash, routeHref, useRoute } from './ui/app/router';
import { SyncPanel } from './ui/sync/SyncPanel';
import { getAudioContext } from './ui/practice';
import { useWakeLock } from './ui/practice/useWakeLock';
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

  // Practice cut off by closing the page last time.
  useEffect(() => {
    void (async () => {
      for (const s of await recoverSessions()) await refreshTasksAfterSession(s);
    })().catch((e) => console.error('Could not recover the last session', e));
  }, []);

  // Computer-keyboard fallback follows the saved setting (on by default).
  useEffect(() => {
    midi.manager.setKeyboardEnabled(loadSettings().keyboardFallback ?? true);
  }, [midi.manager]);

  // The link between this computer and an iPad (or back): pick it up where it was.
  const link = useLink();
  const sync = useSync();
  useEffect(() => getLink().resume(), []);
  useEffect(() => midi.manager.followTab(getActiveTab()), [midi.manager]);
  // Back at the computer after a while: the piano may have slept meanwhile.
  useEffect(() => {
    const back = () => document.visibilityState === 'visible' && void midi.manager.renewIfQuiet();
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [midi.manager]);
  // A computer that sends notes to an iPad gets no mouse or keyboard input: keep it from going to sleep while it is played.
  const sending = link.role === 'host' && link.devices > 0;
  const keepAwake = useWakeLock();
  useEffect(() => {
    if (!sending) return;
    keepAwake();
    return subscribeNotes(keepAwake);
  }, [sending, keepAwake]);
  // iPads allow sound (metronome, count-in) only after a tap on the page; playing the linked piano is no tap.
  const receiving = link.role === 'receiver';
  useEffect(() => {
    if (!receiving) return;
    const unlock = () => void getAudioContext();
    window.addEventListener('click', unlock);
    return () => window.removeEventListener('click', unlock);
  }, [receiving]);

  // Resolve the song for the Practise / Progress pages: URL, else last song, else the first song.
  const wantsSong = route.page === 'practise' || route.page === 'progress' || route.page === 'lesson';
  const routeSongId = wantsSong ? route.songId : undefined;
  const fallbackId = lastSongId && songMap.has(lastSongId) ? lastSongId : songs?.find((s) => s.id === 'ode-to-joy')?.id ?? songs?.[0]?.id;
  useEffect(() => {
    if (!wantsSong || routeSongId || !songs || !fallbackId) return;
    navigate({ ...route, songId: fallbackId } as typeof route, true);
  }, [wantsSong, routeSongId, songs, fallbackId, route]);
  const song = routeSongId ? songMap.get(routeSongId) : undefined;
  // This song was on both devices under two ids, and a sync kept the other one.
  const replacedBy = routeSongId && songs && !song ? getLink().aliasOf(routeSongId) : undefined;
  useEffect(() => {
    if (replacedBy && wantsSong && songMap.has(replacedBy)) navigate({ ...route, songId: replacedBy } as typeof route, true);
  }, [replacedBy, wantsSong, songMap, route]);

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
  // In Follow mode it also listens there: after a pause, starting another piece opens it.
  const [followMode, setFollowMode] = useState(false);
  const onPractise = route.page === 'practise';
  const detectOn = !!songs?.length && route.page !== 'photo' && route.page !== 'lesson' && (!onPractise || followMode);
  const detect = useAutoDetect(songs ?? EMPTY, subscribeNotes, { enabled: detectOn });
  const detected = detect.result.status === 'tracking' && detect.result.confidence >= 0.25 && !!detect.result.songId;
  const detectedHands = detect.result.hands;
  const practiseAt = useCallback((songId: string, bar: number) => navigate({ page: 'practise', songId, bar, hands: detectedHands }), [detectedHands]);

  // Very confident, unambiguous recognition: open the song at that bar (with an Undo toast).
  const historyRef = useRef<TrackerResult[]>([]);
  const prevHash = useRef('#/library');
  const [toast, setToast] = useState<{ title: string; songId: string; back: string }>();
  // After Undo, don't reopen that song until a pause in playing or a move to another page.
  const suppressRef = useRef<UndoSuppression | undefined>(undefined);
  // The notes since the last pause: they go along when a song opens by itself. On the Practise page the
  // song may only change after such a pause (`mayLeave`).
  const phrase = useRef<PlayedNote[]>([]);
  const mayLeave = useRef(false);
  const resetDetect = detect.reset;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeNotes((n) => {
      suppressRef.current = nextSuppression(suppressRef.current, { noteMs: performance.now() });
      phrase.current.push(n);
      clearTimeout(timer);
      timer = setTimeout(() => {
        phrase.current = [];
        historyRef.current = [];
        mayLeave.current = true;
        resetDetect();
      }, PHRASE_PAUSE_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [resetDetect]);
  useEffect(() => {
    mayLeave.current = false;
  }, [pageKey]);
  useEffect(() => {
    suppressRef.current = nextSuppression(suppressRef.current, { page: route.page });
  }, [route.page]);
  useEffect(() => {
    const res = detect.result;
    const hist = historyRef.current;
    if (hist[hist.length - 1] === res) return;
    // still the open song: stay until the next pause
    if (onPractise && res.status === 'tracking' && res.songId === routeSongId && res.confidence >= STAY_CONFIDENCE) mayLeave.current = false;
    const open = detectOn && (!onPractise || mayLeave.current)
      ? shouldAutoOpen(res, hist, {
          enabled: loadSettings().autoOpenDetected,
          page: route.page,
          suppressedSongId: suppressRef.current?.songId,
        })
      : undefined;
    hist.push(res);
    if (hist.length > 8) hist.shift();
    const target = open && songMap.get(open.songId);
    if (open && target && !(onPractise && open.songId === routeSongId)) {
      carryNotes(open.songId, phrase.current);
      phrase.current = [];
      prevHash.current = location.hash || '#/library';
      historyRef.current = [];
      setToast({ title: target.title, songId: open.songId, back: prevHash.current });
      // No `hands`: the player may have started with one hand and then add the other.
      navigate({ page: 'practise', songId: open.songId, bar: open.bar });
    }
  }, [detect.result, detectOn, onPractise, routeSongId, route.page, songMap]);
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
    body = <LibraryScreen onPractise={goPractise} onAddFromPhoto={() => navigate({ page: 'photo' })} panel={<SyncPanel />} version={sync.phase === 'done' ? sync : undefined} />;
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
  } else if (route.page === 'link') {
    body = <LinkPage code={route.code} lastSongId={lastSongId} />;
  } else if (routeSongId && !song) {
    body = (
      <div className="app-page">
        <p className="app-empty">
          This song is not in your library any more. <a href={routeHref({ page: 'library' })}>Choose another in the Library</a>.
        </p>
      </div>
    );
  } else if (route.page === 'lesson') {
    body = song ? <LessonPage key={song.id} song={song} /> : <p className="app-empty">Pick a song in the Library to start a lesson.</p>;
  } else if (route.page === 'practise') {
    body = song ? (
      <PractisePage
        song={song}
        songs={songs}
        bar={route.bar}
        hands={route.hands}
        onPickSong={pickSong('practise')}
        onFollowModeChange={setFollowMode}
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
      <TopBar route={route} midi={midi} link={link} lastSongId={lastSongId} />
      {!onPractise && (welcome || (detectOn && (route.page === 'library' || detected))) && (
        <div className="app-banners">
          {welcome && (
            <div className="app-welcome" role="note">
              <div>
                <strong>Welcome!</strong> Plug in your piano, pick a song and just play: no need to press Start.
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
            onClick={() => {
              suppressRef.current = { songId: toast.songId, page: parseHash(toast.back).page, lastNoteMs: performance.now() };
              setToast(undefined);
            }}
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
/** This much silence ends a phrase: detection starts afresh, and another piece may be opened from the Practise page. */
const PHRASE_PAUSE_MS = 4000;
/** On the Practise page: at this confidence the player is taken to be playing the open song. */
const STAY_CONFIDENCE = 0.6;
