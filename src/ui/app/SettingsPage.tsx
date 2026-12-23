// Settings: MIDI input, latency calibration, timing tolerance, keyboard fallback, photo import key and model,
// AI coaching, library backup / restore, browser support.
import { useRef, useState } from 'react';
import { loadSettings, saveSettings, type ReadFrom } from '../../core/settings';
import { downloadLibraryBackup, importLibrary } from '../../library/libraryStore';
import { runCalibration, type CalibrationResult } from '../../midi/calibration';
import { useMidi } from '../../midi/useMidi';
import { PHOTO_MODELS } from '../../photo/claude';
import { loadPhotoSettings, savePhotoModel } from '../../photo/settings';
import { ApiKeySettings } from '../photo/ApiKeySettings';
import { getAudioContext } from '../practice';
import { routeHref } from './router';
import { canReconnect, midiStatus } from './status';

const TOLERANCES: { value: number; label: string; hint: string }[] = [
  { value: 0.7, label: 'Strict', hint: 'tight timing windows, for polishing' },
  { value: 1, label: 'Normal', hint: 'the default' },
  { value: 1.5, label: 'Relaxed', hint: 'more forgiving, good when learning' },
];

const READ_FROM: { value: ReadFrom; label: string; hint: string }[] = [
  { value: 'sheet', label: 'Sheet music', hint: 'the notation takes up the whole page; the default' },
  { value: 'roll', label: 'Falling notes', hint: 'notes fall onto a keyboard that shows which keys to press' },
  { value: 'both', label: 'Both', hint: 'sheet music above, falling notes below' },
];

export function SettingsPage() {
  const midi = useMidi();
  const [settings, setSettings] = useState(loadSettings);
  const [model, setModel] = useState(() => loadPhotoSettings().model);
  const [calib, setCalib] = useState<CalibrationResult | 'running' | { error: string }>();
  const [backupMsg, setBackupMsg] = useState<{ ok: boolean; text: string }>();
  const restoreInput = useRef<HTMLInputElement>(null);
  const status = midiStatus(midi);

  const update = (patch: Parameters<typeof saveSettings>[0]) => setSettings(saveSettings(patch));
  const tolerance = TOLERANCES.reduce((best, t) => (Math.abs(t.value - settings.timingWindowScale) < Math.abs(best.value - settings.timingWindowScale) ? t : best));

  const calibrate = async () => {
    setCalib('running');
    try {
      const r = await runCalibration({ subscribe: (fn) => midi.manager.subscribe(fn), audioContext: getAudioContext() });
      setCalib(r);
      if (r.ok) {
        midi.setLatency(Math.max(0, r.offsetMs));
        setSettings(loadSettings());
      }
    } catch (e) {
      setCalib({ error: (e as Error)?.message ?? String(e) });
    }
  };

  const restore = async (file: File | undefined) => {
    if (!file) return;
    try {
      const c = await importLibrary(file);
      setBackupMsg({ ok: true, text: `Backup restored: ${c.songs} songs, ${c.sessions} practice sessions, ${c.tasks} tasks.` });
    } catch (e) {
      setBackupMsg({ ok: false, text: `${file.name}: ${(e as Error).message}` });
    }
  };

  return (
    <div className="app-page app-settings">
      <h1 className="app-h1">Settings</h1>

      <section className="app-card">
        <h2>Piano (MIDI input)</h2>
        <p className={`app-status app-status--${status.tone}`}>
          <span className="app-midi-dot" aria-hidden /> {status.text}
        </p>
        {midi.error && <p className="app-muted">{midi.error}</p>}
        {midi.deviceHint && <p className="app-muted">{midi.deviceHint}</p>}
        <div className="app-row">
          <label className="app-field">
            <span>Input device</span>
            <select value={midi.selectedId ?? ''} onChange={(e) => midi.select(e.target.value || undefined)} disabled={midi.status !== 'ready'}>
              <option value="">{midi.inputs.length ? 'Choose a MIDI device' : 'No MIDI device found'}</option>
              {midi.inputs.map((i) => (
                <option key={i.id} value={i.id} disabled={!i.connected}>
                  {i.name}
                  {i.connected ? '' : ' (disconnected)'}
                </option>
              ))}
            </select>
          </label>
          {(midi.status === 'idle' || midi.status === 'denied' || midi.status === 'error') && (
            <button type="button" className="app-btn app-btn--primary" onClick={midi.connect}>
              {midi.status === 'idle' ? 'Connect piano' : 'Try again'}
            </button>
          )}
          {midi.status === 'ready' && (
            <button type="button" className={`app-btn${canReconnect(midi) ? ' app-btn--primary' : ''}`} onClick={midi.reconnect} data-testid="reconnect-piano">
              Reconnect
            </button>
          )}
        </div>
        <p className="app-muted">
          Connect the piano with a USB cable and switch it on; it is picked up automatically and remembered, also after re-plugging.
        </p>
        <label className="app-toggle">
          <input
            type="checkbox"
            checked={midi.keyboardEnabled}
            onChange={(e) => {
              midi.setKeyboardEnabled(e.target.checked);
              update({ keyboardFallback: e.target.checked });
            }}
          />
          <span>
            Computer keyboard as piano
            <small>A W S E D F T G Y H U J K play C to C; Z / X shift an octave down / up.</small>
          </span>
        </label>
      </section>

      <section className="app-card">
        <h2>Read from</h2>
        <p>What the Practise page shows while you play.</p>
        <div className="app-seg" role="radiogroup" aria-label="Read from">
          {READ_FROM.map((r) => (
            <button
              key={r.value}
              type="button"
              role="radio"
              aria-checked={settings.readFrom === r.value}
              className={settings.readFrom === r.value ? 'on' : ''}
              onClick={() => update({ readFrom: r.value })}
            >
              {r.label}
            </button>
          ))}
        </div>
        <p className="app-muted">
          {READ_FROM.filter((r) => r.value === settings.readFrom).map((r) => `${r.label}: ${r.hint}.`)} Songs without sheet music always show falling notes.
        </p>
      </section>

      <section className="app-card">
        <h2>Song recognition</h2>
        <label className="app-toggle">
          <input type="checkbox" checked={settings.autoOpenDetected ?? true} onChange={(e) => update({ autoOpenDetected: e.target.checked })} />
          <span>
            Open the song automatically when it's recognised
            <small>When the app is very sure which piece you are playing it opens it at that bar. In Follow mode this also works on the Practise page, after a short pause.</small>
          </span>
        </label>
      </section>

      <section className="app-card">
        <h2>Latency</h2>
        <p>
          Every digital piano and computer adds a small delay between pressing a key and the app hearing it. Measuring it makes the timing
          judgements fair.
        </p>
        <ol className="app-steps">
          <li>Use your speakers or headphones at a comfortable volume.</li>
          <li>Press <strong>Measure latency</strong>. After a short pause you will hear 8 clicks.</li>
          <li>Tap any piano key exactly in time with each click, as if playing along.</li>
        </ol>
        <div className="app-row">
          <button type="button" className="app-btn app-btn--primary" onClick={calibrate} disabled={calib === 'running'}>
            {calib === 'running' ? 'Listening… tap along with the clicks' : 'Measure latency'}
          </button>
          <label className="app-field app-field--inline">
            <span>Current latency</span>
            <input
              type="number"
              min={0}
              max={500}
              step={5}
              value={midi.latencyMs}
              onChange={(e) => {
                midi.setLatency(Number(e.target.value) || 0);
                setSettings(loadSettings());
              }}
            />
            <span>ms</span>
          </label>
        </div>
        {calib && calib !== 'running' && (
          <p className={'error' in calib || !calib.ok ? 'app-note app-note--warn' : 'app-note app-note--ok'} role="status">
            {'error' in calib
              ? `Calibration failed: ${calib.error}`
              : calib.ok
                ? `Measured ${calib.offsetMs} ms (taps varied by about ±${calib.spreadMs} ms). Saved.`
                : calib.samples.length < 3
                  ? `Only ${calib.samples.length} taps were heard. Check that the piano is connected, then try again.`
                  : `The taps were too uneven (±${calib.spreadMs} ms) to be sure. Try again, tapping steadily with the clicks.`}
          </p>
        )}
      </section>

      <section className="app-card">
        <h2>Timing tolerance</h2>
        <p>How close to the beat a note must be to count as on time (play-along mode).</p>
        <div className="app-seg" role="radiogroup" aria-label="Timing tolerance">
          {TOLERANCES.map((t) => (
            <button
              key={t.label}
              type="button"
              role="radio"
              aria-checked={tolerance === t}
              className={tolerance === t ? 'on' : ''}
              onClick={() => update({ timingWindowScale: t.value })}
            >
              {t.label}
            </button>
          ))}
        </div>
        <p className="app-muted">{tolerance.label}: {tolerance.hint}.</p>
      </section>

      <section className="app-card">
        <h2>Photo import and AI coaching</h2>
        <ApiKeySettings onChange={(key) => setSettings((s) => ({ ...s, anthropicApiKey: key || undefined }))} />
        <div className="app-row">
          <label className="app-field">
            <span>Model for reading photos</span>
            <select
              value={model}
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
        </div>
        <label className="app-toggle">
          <input type="checkbox" checked={settings.aiCoaching} onChange={(e) => update({ aiCoaching: e.target.checked })} />
          <span>
            AI coaching
            <small>
              Lets the coach ask Claude for a practice plan from your statistics (uses the API key above).
              {settings.aiCoaching && !settings.anthropicApiKey ? ' Add an API key to use it.' : ''}
            </small>
          </span>
        </label>
      </section>

      <section className="app-card">
        <h2>Library backup</h2>
        <p>Songs, practice history and tasks are stored only in this browser. Download a backup now and then, or to move to another computer.</p>
        <div className="app-row">
          <button
            type="button"
            className="app-btn"
            onClick={() => void downloadLibraryBackup().catch((e) => setBackupMsg({ ok: false, text: `Backup failed: ${(e as Error).message}` }))}
          >
            Download backup
          </button>
          <button type="button" className="app-btn" onClick={() => restoreInput.current?.click()}>
            Restore from backup…
          </button>
          <input
            ref={restoreInput}
            type="file"
            hidden
            accept=".json,application/json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              void restore(f);
            }}
          />
        </div>
        {backupMsg && <p className={`app-note ${backupMsg.ok ? 'app-note--ok' : 'app-note--warn'}`}>{backupMsg.text}</p>}
      </section>

      <section className="app-card">
        <h2>Browser support</h2>
        <p>
          Use <strong>Chrome</strong>, <strong>Edge</strong> or <strong>Firefox</strong> (108 or newer) on a computer or tablet. Safari does not support
          Web MIDI, so a piano cannot be plugged into it directly. The first time, the browser asks for permission to use
          MIDI devices; allow it.
        </p>
        <p>
          On an iPad, or in Safari, plug the piano into a computer and choose <a href={routeHref({ page: 'link' })}>Use on iPad</a> there.
        </p>
      </section>
    </div>
  );
}
