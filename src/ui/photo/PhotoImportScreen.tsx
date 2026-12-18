import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Song } from '../../core/types';
import { checkScore, issuesByMeasure } from '../../photo/check';
import { estimatePageCostUsd, modelInfo, PHOTO_MODELS, PhotoReadError, readPage, usageCostUsd, type Usage } from '../../photo/claude';
import { prepareImage, type CropRect } from '../../photo/image';
import { loadPhotoSettings, savePhotoModel } from '../../photo/settings';
import { stitchPages } from '../../photo/stitch';
import { scoreToSong, scoreToSongWithXml } from '../../photo/toSong';
import type { PageMeasure, PageReading } from '../../photo/types';
import { ApiKeySettings } from './ApiKeySettings';
import { CropEditor } from './CropEditor';
import { MeasureEditor } from './MeasureEditor';
import { playMeasure } from './playBar';
import './photo.css';

type Props = { onSaved(song: Song): void; onCancel(): void };

type PageStatus = 'new' | 'preparing' | 'reading' | 'done' | 'error';

type PageItem = {
  id: string;
  file: Blob;
  name: string;
  url: string; // object URL of the original
  crop?: CropRect;
  status: PageStatus;
  error?: string;
  chars?: number;
  preparedUrl?: string;
  reading?: PageReading;
  usage?: Usage;
  model?: string;
};

let nextId = 1;
const money = (usd: number) => (usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`);

export function PhotoImportScreen({ onSaved, onCancel }: Props) {
  const [apiKey, setApiKey] = useState(() => loadPhotoSettings().apiKey);
  const [model, setModel] = useState(() => loadPhotoSettings().model);
  const [pages, setPages] = useState<PageItem[]>([]);
  const pagesRef = useRef(pages);
  useEffect(() => {
    pagesRef.current = pages;
  }, [pages]);
  const [running, setRunning] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const [view, setView] = useState<'pages' | 'review'>('pages');
  const [cropping, setCropping] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [meta, setMeta] = useState<{ title?: string; composer?: string; tempo?: string }>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // Revoke object URLs on unmount.
  useEffect(() => () => pagesRef.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const update = useCallback((id: string, patch: Partial<PageItem>) => setPages((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p))), []);

  const addFiles = useCallback((files: Iterable<File>) => {
    const imgs = [...files].filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) return;
    setPages((ps) => [
      ...ps,
      ...imgs.map((f) => ({ id: `p${nextId++}`, file: f, name: f.name || 'Pasted image', url: URL.createObjectURL(f), status: 'new' as const })),
    ]);
  }, []);

  // Paste images anywhere on the screen.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.some((f) => f.type.startsWith('image/'))) {
        e.preventDefault();
        addFiles(files);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [addFiles]);

  const move = (id: string, delta: number) =>
    setPages((ps) => {
      const i = ps.findIndex((p) => p.id === id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= ps.length) return ps;
      const next = [...ps];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const remove = (id: string) =>
    setPages((ps) => {
      const p = ps.find((x) => x.id === id);
      if (p) URL.revokeObjectURL(p.url);
      return ps.filter((x) => x.id !== id);
    });

  /** Reads one page; `index` gives the page number and the previous page's context. */
  const processOne = async (id: string, signal: AbortSignal) => {
    const list = pagesRef.current;
    const index = list.findIndex((p) => p.id === id);
    const page = list[index];
    if (!page) return;
    update(id, { status: 'preparing', error: undefined, chars: 0 });
    try {
      const img = await prepareImage(page.file, { crop: page.crop });
      update(id, { status: 'reading', preparedUrl: img.dataUrl });
      const prevReadings = stitchPages(list.slice(0, index).map((p) => p.reading));
      const last = prevReadings.measures[prevReadings.measures.length - 1];
      const res = await readPage({
        apiKey,
        model,
        imageBase64: img.base64,
        mediaType: img.mediaType,
        pageNumber: index + 1,
        pageCount: list.length,
        previous: last ? { keySignatureFifths: last.keyFifths, timeSignature: last.timeSig, nextMeasureNumber: last.printedNumber + 1 } : undefined,
        signal,
        onProgress: ({ chars }) => update(id, { chars }),
      });
      update(id, { status: 'done', reading: res.reading, usage: res.usage, model: res.model });
    } catch (e) {
      const msg = e instanceof PhotoReadError ? e.message : e instanceof Error ? e.message : String(e);
      update(id, { status: 'error', error: e instanceof PhotoReadError && e.kind === 'aborted' ? 'Cancelled.' : msg });
      if (e instanceof PhotoReadError && e.kind === 'auth') throw e;
    }
  };

  const run = async (ids: string[]) => {
    if (!ids.length) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    try {
      for (const id of ids) {
        if (ctrl.signal.aborted) break;
        await processOne(id, ctrl.signal);
      }
    } catch {
      // auth errors stop the batch; the message is shown on the page
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const processAll = () => run(pages.filter((p) => p.status !== 'done').map((p) => p.id));

  const setReading = (pageIndex: number, fn: (r: PageReading) => PageReading) =>
    setPages((ps) => ps.map((p, i) => (i === pageIndex && p.reading ? { ...p, reading: fn(p.reading) } : p)));

  const updateMeasure = (pageIndex: number, indexInPage: number, next: PageMeasure) =>
    setReading(pageIndex, (r) => ({ ...r, measures: r.measures.map((m, j) => (j === indexInPage ? next : m)) }));

  const score = useMemo(() => stitchPages(pages.map((p) => p.reading)), [pages]);
  const issues = useMemo(() => checkScore(score), [score]);
  const byMeasure = useMemo(() => issuesByMeasure(issues), [issues]);
  const flaggedCount = byMeasure.size;

  const title = meta.title ?? score.title ?? '';
  const composer = meta.composer ?? score.composer ?? '';
  const tempo = meta.tempo ?? (score.tempoBpm ? String(score.tempoBpm) : '');
  const bpm = Number(tempo) > 0 ? Number(tempo) : 90;

  const doneCount = pages.filter((p) => p.status === 'done').length;
  const spent = pages.reduce((s, p) => s + (p.usage ? usageCostUsd(p.model ?? model, p.usage) : 0), 0);
  const perPage = estimatePageCostUsd(model);

  const save = () => {
    setSaveError(null);
    const songMeta = { title, composer, tempoBpm: bpm };
    let song: Song;
    try {
      song = scoreToSongWithXml(score, songMeta);
    } catch (e) {
      // Notation display is optional: keep the import even if MusicXML generation fails.
      console.warn('songToMusicXml failed; saving without notation', e);
      song = scoreToSong(score, songMeta);
    }
    if (!song.notes.length) {
      setSaveError('There are no notes to save yet.');
      return;
    }
    onSaved(song);
  };

  const cancel = () => {
    if (doneCount > 0 && !window.confirm('Discard this import?')) return;
    abortRef.current?.abort();
    onCancel();
  };

  const croppingPage = pages.find((p) => p.id === cropping);

  return (
    <div className="pi-screen">
      <header className="pi-top pi-row">
        <h2>Import from photos</h2>
        <span className="pi-spacer" />
        {view === 'review' && (
          <button type="button" className="pi-btn" onClick={() => setView('pages')}>
            ← Pages
          </button>
        )}
        <button type="button" className="pi-btn pi-btn-quiet" onClick={cancel}>
          Cancel
        </button>
      </header>

      {!apiKey && <ApiKeySettings onChange={setApiKey} />}

      {view === 'pages' && (
        <>
          <div
            className={`pi-drop${dragOver ? ' pi-drop-over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              addFiles(e.dataTransfer.files);
            }}
          >
            <p>
              Take a photo of each page, or drop / paste images here. Hold the phone straight above the page, in good even light, with the
              whole page in view.
            </p>
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              multiple
              capture="environment"
              hidden
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <button type="button" className="pi-btn pi-btn-primary" onClick={() => fileInput.current?.click()}>
              Add pages
            </button>
          </div>

          {pages.length > 0 && (
            <ol className="pi-pages">
              {pages.map((p, i) => (
                <li key={p.id} className={`pi-page pi-status-${p.status}`}>
                  <img src={p.preparedUrl ?? p.url} alt={`Page ${i + 1}`} />
                  <div className="pi-page-info">
                    <div className="pi-row">
                      <strong>Page {i + 1}</strong>
                      <span className="pi-muted pi-ellipsis">{p.name}</span>
                    </div>
                    <div className="pi-page-status" aria-live="polite">
                      {p.status === 'new' && (p.crop ? 'Cropped, ready' : 'Ready')}
                      {p.status === 'preparing' && 'Preparing image…'}
                      {p.status === 'reading' && `Reading with Claude… ${p.chars ? `(${Math.round(p.chars / 1000)}k characters so far)` : ''}`}
                      {p.status === 'done' &&
                        `Read ${p.reading?.measures.length ?? 0} bars${p.usage ? ` · ${money(usageCostUsd(p.model ?? model, p.usage))}` : ''}`}
                      {p.status === 'error' && <span className="pi-error">{p.error}</span>}
                    </div>
                    <div className="pi-row">
                      <button type="button" className="pi-btn pi-btn-icon" aria-label="Move up" disabled={running || i === 0} onClick={() => move(p.id, -1)}>
                        ↑
                      </button>
                      <button type="button" className="pi-btn pi-btn-icon" aria-label="Move down" disabled={running || i === pages.length - 1} onClick={() => move(p.id, 1)}>
                        ↓
                      </button>
                      <button type="button" className="pi-btn pi-btn-quiet" disabled={running} onClick={() => setCropping(p.id)}>
                        Crop
                      </button>
                      {(p.status === 'error' || p.status === 'done') && (
                        <button type="button" className="pi-btn pi-btn-quiet" disabled={running || !apiKey} onClick={() => run([p.id])}>
                          {p.status === 'error' ? 'Retry' : 'Re-read'}
                        </button>
                      )}
                      <button type="button" className="pi-btn pi-btn-quiet" disabled={running} onClick={() => remove(p.id)}>
                        Remove
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          )}

          {pages.length > 0 && (
            <div className="pi-actions">
              <label>
                Model{' '}
                <select
                  value={model}
                  disabled={running}
                  onChange={(e) => {
                    setModel(e.target.value);
                    savePhotoModel(e.target.value);
                  }}
                >
                  {PHOTO_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              <span className="pi-muted">
                Roughly {money(perPage)} per page with {modelInfo(model).label.replace(/ \(.*\)/, '')} (dense pages cost more)
                {spent > 0 ? ` · spent so far ${money(spent)}` : ''}
              </span>
              <span className="pi-spacer" />
              {running ? (
                <button type="button" className="pi-btn" onClick={() => abortRef.current?.abort()}>
                  Stop
                </button>
              ) : (
                pages.some((p) => p.status !== 'done') && (
                  <button type="button" className="pi-btn pi-btn-primary" disabled={!apiKey} onClick={processAll}>
                    Read {pages.filter((p) => p.status !== 'done').length === pages.length ? 'pages' : 'remaining pages'}
                  </button>
                )
              )}
              <button type="button" className="pi-btn pi-btn-primary" disabled={doneCount === 0 || running} onClick={() => setView('review')}>
                Review →
              </button>
            </div>
          )}
        </>
      )}

      {view === 'review' && (
        <>
          <div className="pi-meta">
            <label>
              Title
              <input value={title} onChange={(e) => setMeta((m) => ({ ...m, title: e.target.value }))} placeholder="Untitled" />
            </label>
            <label>
              Composer
              <input value={composer} onChange={(e) => setMeta((m) => ({ ...m, composer: e.target.value }))} />
            </label>
            <label>
              Tempo (♩ per minute)
              <input inputMode="numeric" value={tempo} onChange={(e) => setMeta((m) => ({ ...m, tempo: e.target.value.replace(/[^\d.]/g, '') }))} placeholder="90" />
            </label>
            {score.tempoText && <span className="pi-muted">Marked “{score.tempoText}”</span>}
          </div>
          <p className={flaggedCount ? 'pi-summary pi-summary-warn' : 'pi-summary'}>
            {score.measures.length} bars read.{' '}
            {flaggedCount
              ? `${flaggedCount} bar${flaggedCount === 1 ? ' needs' : 's need'} a look (highlighted). Compare each with the photo, fix it, and play it back.`
              : 'No problems found — still worth a quick listen.'}
            {flaggedCount > 0 && (
              <>
                {' '}
                Jump to:{' '}
                {[...byMeasure.keys()].map((n) => (
                  <a key={n} href={`#pi-m-${n}`} className="pi-jump">
                    {n}
                  </a>
                ))}
              </>
            )}
          </p>

          {pages.map((p, pi) =>
            p.reading ? (
              <div key={p.id} className="pi-review-page">
                <div className="pi-review-photo">
                  <img src={p.preparedUrl ?? p.url} alt={`Page ${pi + 1}`} />
                  <div className="pi-row">
                    <strong>Page {pi + 1}</strong>
                    <button type="button" className="pi-btn pi-btn-quiet" disabled={running || !apiKey} onClick={() => run([p.id])}>
                      {p.status === 'reading' || p.status === 'preparing' ? 'Reading…' : 'Re-read page'}
                    </button>
                  </div>
                  {p.status === 'error' && <p className="pi-error">{p.error}</p>}
                </div>
                <div className="pi-review-measures">
                  {score.measures
                    .filter((sm) => sm.pageIndex === pi)
                    .map((sm) => (
                      <MeasureEditor
                        key={sm.number}
                        sm={sm}
                        issues={byMeasure.get(sm.number) ?? []}
                        onChange={(next) => updateMeasure(pi, sm.indexInPage, next)}
                        onPlay={() => void playMeasure(sm, bpm).catch((e) => console.warn('playback failed', e))}
                      />
                    ))}
                </div>
              </div>
            ) : null,
          )}

          <div className="pi-actions">
            {saveError && <span className="pi-error">{saveError}</span>}
            <span className="pi-spacer" />
            <button type="button" className="pi-btn pi-btn-primary" onClick={save} disabled={running || score.measures.length === 0}>
              Save song
            </button>
          </div>
        </>
      )}

      {croppingPage && (
        <CropEditor
          src={croppingPage.url}
          initial={croppingPage.crop}
          onCancel={() => setCropping(null)}
          onApply={(crop) => {
            update(croppingPage.id, { crop, preparedUrl: undefined, status: croppingPage.status === 'done' ? 'done' : 'new' });
            setCropping(null);
          }}
        />
      )}
    </div>
  );
}

export default PhotoImportScreen;
