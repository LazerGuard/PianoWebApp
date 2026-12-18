import { useState } from 'react';
import { loadPhotoSettings, saveApiKey } from '../../photo/settings';
import './photo.css';

type Props = {
  /** Called after the key is saved or removed (empty string when removed). */
  onChange?(key: string): void;
  /** Start with the input open even when a key is saved. */
  startEditing?: boolean;
};

const mask = (k: string) => (k.length > 12 ? `${k.slice(0, 7)}…${k.slice(-4)}` : '••••');

/** Enter, change or remove the Anthropic API key used for photo import (stored in this browser only). */
export function ApiKeySettings({ onChange, startEditing }: Props) {
  const [saved, setSaved] = useState(() => loadPhotoSettings().apiKey);
  const [editing, setEditing] = useState(startEditing || !saved);
  const [draft, setDraft] = useState('');
  const [show, setShow] = useState(false);

  const save = () => {
    const key = draft.trim();
    if (!key) return;
    saveApiKey(key);
    setSaved(key);
    setDraft('');
    setEditing(false);
    onChange?.(key);
  };
  const remove = () => {
    saveApiKey('');
    setSaved('');
    setEditing(true);
    onChange?.('');
  };

  return (
    <div className="pi-apikey">
      {editing ? (
        <form
          className="pi-apikey-form"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <label htmlFor="pi-apikey-input">Anthropic API key</label>
          <div className="pi-row">
            <input
              id="pi-apikey-input"
              type={show ? 'text' : 'password'}
              autoComplete="off"
              spellCheck={false}
              placeholder="sk-ant-…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="button" className="pi-btn pi-btn-quiet" onClick={() => setShow((s) => !s)}>
              {show ? 'Hide' : 'Show'}
            </button>
            <button type="submit" className="pi-btn pi-btn-primary" disabled={!draft.trim()}>
              Save key
            </button>
            {saved && (
              <button type="button" className="pi-btn pi-btn-quiet" onClick={() => setEditing(false)}>
                Cancel
              </button>
            )}
          </div>
        </form>
      ) : (
        <div className="pi-row">
          <span>
            API key saved: <code>{mask(saved)}</code>
          </span>
          <button type="button" className="pi-btn pi-btn-quiet" onClick={() => setEditing(true)}>
            Change
          </button>
          <button type="button" className="pi-btn pi-btn-quiet" onClick={remove}>
            Remove
          </button>
        </div>
      )}
      <p className="pi-note">
        Reading sheet music from photos uses Claude through your own API key (create one in the Claude Console). The key stays in this
        browser&apos;s local storage and is sent only to Anthropic. Each page costs a little — usually a few cents to about thirty cents,
        depending on the model and how dense the page is.
      </p>
    </div>
  );
}

export default ApiKeySettings;
