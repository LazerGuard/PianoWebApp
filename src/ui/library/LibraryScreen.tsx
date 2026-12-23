import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { db as defaultDb, type PianoDb } from '../../core/db';
import type { Song, SongSource } from '../../core/types';
import { seedCatalog } from '../../library/catalog';
import {
  deleteSong, downloadLibraryBackup, exportSongMusicXml, IMPORT_EXTENSIONS, importFiles, importLibrary, listSongs,
  songStats, updateSong, type SongStats,
} from '../../library/libraryStore';
import { formatLastPractised, formatPercent } from './format';
import './LibraryScreen.css';

export type LibraryScreenProps = {
  onPractise(song: Song): void;
  onAddFromPhoto?(): void;
  /** Shown under the header, e.g. the Sync button. */
  panel?: ReactNode;
  /** Change to read the library again after it was changed from outside. */
  version?: unknown;
  /** Database to use (defaults to the app database); handy for tests. */
  db?: PianoDb;
};

type SourceFilter = 'all' | 'catalog' | 'mine' | SongSource;
type SortKey = 'title' | 'level' | 'recent' | 'added';
type Message = { id: number; kind: 'ok' | 'error'; text: string };

const SOURCE_LABEL: Record<SongSource, string> = { catalog: 'Built-in', musicxml: 'MusicXML', midi: 'MIDI', photo: 'Photo' };

let msgId = 0;

export function LibraryScreen({ onPractise, onAddFromPhoto, panel, version, db = defaultDb }: LibraryScreenProps) {
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [stats, setStats] = useState<Record<string, SongStats>>({});
  const [search, setSearch] = useState('');
  const [level, setLevel] = useState<number>(0);
  const [source, setSource] = useState<SourceFilter>('all');
  const [sort, setSort] = useState<SortKey>('title');
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const backupInput = useRef<HTMLInputElement>(null);

  const say = useCallback((kind: Message['kind'], text: string) => {
    setMessages((m) => [...m, { id: ++msgId, kind, text }]);
  }, []);

  const refresh = useCallback(async () => {
    const [s, st] = await Promise.all([listSongs(db), songStats(db)]);
    setSongs(s);
    setStats(st);
  }, [db]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await seedCatalog(db);
      } catch (e) {
        if (!cancelled) say('error', `Could not load the built-in songs: ${(e as Error).message}`);
      }
      try {
        if (!cancelled) await refresh();
      } catch (e) {
        if (!cancelled) { setSongs([]); say('error', `Could not open the library: ${(e as Error).message}`); }
      }
    })();
    return () => { cancelled = true; };
  }, [db, refresh, say]);

  const seenVersion = useRef(version);
  useEffect(() => {
    if (seenVersion.current === version) return;
    seenVersion.current = version;
    refresh().catch((e) => say('error', `Could not open the library: ${(e as Error).message}`));
  }, [version, refresh, say]);

  const handleFiles = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    try {
      const results = await importFiles(files, db);
      for (const r of results) {
        if (r.song) say('ok', `Imported “${r.song.title}” (${r.song.notes.length} notes).`);
        else say('error', `${r.fileName}: ${r.error}`);
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const c = await importLibrary(file, db);
      say('ok', `Backup restored: ${c.songs} songs, ${c.sessions} practice sessions, ${c.tasks} tasks.`);
      await refresh();
    } catch (e) {
      say('error', `${file.name}: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleBackup = async () => {
    try {
      await downloadLibraryBackup(db);
    } catch (e) {
      say('error', `Backup failed: ${(e as Error).message}`);
    }
  };

  const onDragOver = (e: DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDragging(true);
  };
  const onDragLeave = (e: DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void handleFiles(Array.from(e.dataTransfer.files));
  };

  const visible = useMemo(() => {
    if (!songs) return [];
    const q = search.trim().toLowerCase();
    const list = songs.filter((s) => {
      if (level && s.level !== level) return false;
      if (source === 'catalog' && s.source !== 'catalog') return false;
      if (source === 'mine' && s.source === 'catalog') return false;
      if (source !== 'all' && source !== 'catalog' && source !== 'mine' && s.source !== source) return false;
      if (q && ![s.title, s.composer ?? '', s.key ?? '', ...(s.tags ?? [])].some((t) => t.toLowerCase().includes(q))) return false;
      return true;
    });
    const byTitle = (a: Song, b: Song) => a.title.localeCompare(b.title);
    const cmp: Record<SortKey, (a: Song, b: Song) => number> = {
      title: byTitle,
      level: (a, b) => (a.level ?? 9) - (b.level ?? 9) || byTitle(a, b),
      recent: (a, b) => (stats[b.id]?.lastPractised ?? '').localeCompare(stats[a.id]?.lastPractised ?? '') || byTitle(a, b),
      added: (a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || byTitle(a, b),
    };
    return list.sort(cmp[sort]);
  }, [songs, search, level, source, sort, stats]);

  const filtersActive = !!search || !!level || source !== 'all';

  return (
    <div className={`lib${dragging ? ' lib--dragging' : ''}`} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <header className="lib-header">
        <h1>Library</h1>
        <div className="lib-header-actions">
          <button className="lib-btn lib-btn--primary" onClick={() => fileInput.current?.click()} disabled={busy}>
            Import files
          </button>
          {onAddFromPhoto && (
            <button className="lib-btn" onClick={onAddFromPhoto} disabled={busy}>Add from photo</button>
          )}
          <button className="lib-btn" onClick={handleBackup} disabled={busy} title="Download all songs and practice history as JSON">
            Back up library
          </button>
          <button className="lib-btn" onClick={() => backupInput.current?.click()} disabled={busy} title="Restore a JSON backup">
            Restore backup
          </button>
        </div>
        <input
          ref={fileInput} type="file" multiple hidden accept={IMPORT_EXTENSIONS.join(',')} data-testid="import-input"
          onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; void handleFiles(f); }}
        />
        <input
          ref={backupInput} type="file" hidden accept=".json,application/json" data-testid="restore-input"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void handleRestore(f); }}
        />
      </header>

      {panel}

      <p className="lib-hint">
        Import MusicXML (.musicxml, .xml, .mxl) or MIDI (.mid) files with the button above, or drop them anywhere on this page.
      </p>

      {messages.length > 0 && (
        <ul className="lib-messages" aria-live="polite">
          {messages.map((m) => (
            <li key={m.id} className={`lib-msg lib-msg--${m.kind}`} role={m.kind === 'error' ? 'alert' : undefined}>
              <span>{m.text}</span>
              <button className="lib-msg-close" aria-label="Dismiss" onClick={() => setMessages((ms) => ms.filter((x) => x.id !== m.id))}>×</button>
            </li>
          ))}
        </ul>
      )}

      <div className="lib-filters">
        <input
          className="lib-search" type="search" placeholder="Search title, composer, key, tag…" value={search}
          onChange={(e) => setSearch(e.target.value)} aria-label="Search songs"
        />
        <div className="lib-levels" role="group" aria-label="Level">
          {[0, 1, 2, 3, 4, 5].map((l) => (
            <button key={l} className={`lib-chip${level === l ? ' lib-chip--on' : ''}`} aria-pressed={level === l} onClick={() => setLevel(l)}>
              {l === 0 ? 'All levels' : `Level ${l}`}
            </button>
          ))}
        </div>
        <label className="lib-select">
          Source
          <select value={source} onChange={(e) => setSource(e.target.value as SourceFilter)}>
            <option value="all">All</option>
            <option value="catalog">Built-in</option>
            <option value="mine">My imports</option>
            <option value="musicxml">MusicXML</option>
            <option value="midi">MIDI</option>
            <option value="photo">Photo</option>
          </select>
        </label>
        <label className="lib-select">
          Sort
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            <option value="title">Title</option>
            <option value="level">Level</option>
            <option value="recent">Recently practised</option>
            <option value="added">Recently added</option>
          </select>
        </label>
      </div>

      {songs === null ? (
        <p className="lib-empty">Loading…</p>
      ) : visible.length === 0 ? (
        <p className="lib-empty">
          {filtersActive ? 'No songs match these filters.' : 'Your library is empty. Import a MusicXML or MIDI file to get started.'}
        </p>
      ) : (
        <ul className="lib-grid">
          {visible.map((s) => (
            <SongCard
              key={s.id} song={s} stats={stats[s.id]} onPractise={onPractise}
              onUpdate={async (changes) => { await updateSong(s.id, changes, db); await refresh(); }}
              onDelete={async () => { await deleteSong(s.id, db); say('ok', `Deleted “${s.title}”.`); await refresh(); }}
              onError={(text) => say('error', text)}
            />
          ))}
        </ul>
      )}

      {dragging && <div className="lib-dropzone" aria-hidden>Drop MusicXML or MIDI files to import</div>}
    </div>
  );
}

type CardProps = {
  song: Song;
  stats?: SongStats;
  onPractise(song: Song): void;
  onUpdate(changes: { title?: string; tempoBpm?: number; level?: number }): Promise<void>;
  onDelete(): Promise<void>;
  onError(text: string): void;
};

function SongCard({ song, stats, onPractise, onUpdate, onDelete, onError }: CardProps) {
  const [mode, setMode] = useState<'view' | 'edit' | 'delete'>('view');
  const [title, setTitle] = useState(song.title);
  const [tempo, setTempo] = useState(String(song.tempoBpm));
  const [lvl, setLvl] = useState(String(song.level ?? ''));
  const [error, setError] = useState<string | null>(null);

  const startEdit = () => {
    setTitle(song.title);
    setTempo(String(song.tempoBpm));
    setLvl(String(song.level ?? ''));
    setError(null);
    setMode('edit');
  };

  const save = async () => {
    const changes: { title?: string; tempoBpm?: number; level?: number } = {};
    if (title.trim() !== song.title) changes.title = title;
    const t = Number(tempo);
    if (t !== song.tempoBpm) changes.tempoBpm = t;
    if (lvl && Number(lvl) !== song.level) changes.level = Number(lvl);
    try {
      if (Object.keys(changes).length) await onUpdate(changes);
      setMode('view');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const exportXml = () => {
    try {
      exportSongMusicXml(song);
    } catch (e) {
      onError(`Could not export “${song.title}”: ${(e as Error).message}`);
    }
  };

  const bars = song.measures.length;
  return (
    <li className="lib-card">
      <div className="lib-card-main">
        <h2 className="lib-card-title" title={song.title}>{song.title}</h2>
        {song.composer && <p className="lib-card-composer">{song.composer}</p>}
        <div className="lib-badges">
          {song.level ? <span className={`lib-badge lib-badge--level lib-level-${song.level}`}>Level {song.level}</span> : null}
          <span className="lib-badge">{SOURCE_LABEL[song.source]}</span>
          {song.key && <span className="lib-badge">{song.key}</span>}
          <span className="lib-badge">{song.timeSig[0]}/{song.timeSig[1]}</span>
          <span className="lib-badge">♩ = {song.tempoBpm}</span>
          <span className="lib-badge">{bars} {bars === 1 ? 'bar' : 'bars'}</span>
        </div>
        <p className="lib-card-stats">
          <span>Best: <strong>{formatPercent(stats?.bestAccuracy)}</strong></span>
          <span>{formatLastPractised(stats?.lastPractised)}</span>
        </p>
      </div>

      {mode === 'view' && (
        <div className="lib-card-actions">
          <button className="lib-btn lib-btn--primary" onClick={() => onPractise(song)}>Practise</button>
          <button className="lib-btn lib-btn--small" onClick={startEdit}>Edit</button>
          <button className="lib-btn lib-btn--small" onClick={exportXml}>Export MusicXML</button>
          <button className="lib-btn lib-btn--small lib-btn--danger" onClick={() => setMode('delete')}>Delete</button>
        </div>
      )}

      {mode === 'edit' && (
        <form className="lib-edit" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></label>
          <div className="lib-edit-row">
            <label>Tempo (BPM)<input type="number" min={20} max={400} value={tempo} onChange={(e) => setTempo(e.target.value)} /></label>
            <label>Level
              <select value={lvl} onChange={(e) => setLvl(e.target.value)}>
                {!song.level && <option value="">–</option>}
                {[1, 2, 3, 4, 5].map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </label>
          </div>
          {error && <p className="lib-edit-error" role="alert">{error}</p>}
          <div className="lib-card-actions">
            <button type="submit" className="lib-btn lib-btn--primary">Save</button>
            <button type="button" className="lib-btn" onClick={() => setMode('view')}>Cancel</button>
          </div>
        </form>
      )}

      {mode === 'delete' && (
        <div className="lib-confirm" role="alertdialog" aria-label={`Delete ${song.title}?`}>
          <p>Delete “{song.title}” and its practice history?{song.source === 'catalog' ? ' Built-in songs are restored the next time the library opens.' : ''}</p>
          <div className="lib-card-actions">
            <button className="lib-btn lib-btn--danger-solid" onClick={() => { onDelete().catch((e) => onError((e as Error).message)); }}>Delete</button>
            <button className="lib-btn" onClick={() => setMode('view')}>Cancel</button>
          </div>
        </div>
      )}
    </li>
  );
}

export default LibraryScreen;
