import type { Song } from '../../core/types';

type Props = { songs: Song[]; value?: string; onChange(id: string): void; label?: string };

/** Compact song selector: built-in songs and the player's own, by title. */
export function SongPicker({ songs, value, onChange, label = 'Song' }: Props) {
  const mine = songs.filter((s) => s.source !== 'catalog');
  const builtIn = songs.filter((s) => s.source === 'catalog');
  const opt = (s: Song) => (
    <option key={s.id} value={s.id}>
      {s.title}
      {s.composer ? ` – ${s.composer}` : ''}
      {s.level ? ` (level ${s.level})` : ''}
    </option>
  );
  return (
    <label className="app-picker">
      <span>{label}</span>
      <select value={value ?? ''} onChange={(e) => {
          e.currentTarget.blur(); // otherwise computer-keyboard piano keys would change the song
          if (e.target.value) onChange(e.target.value);
        }}>
        {!value && <option value="">Choose a song…</option>}
        {mine.length > 0 && <optgroup label="My songs">{mine.map(opt)}</optgroup>}
        {builtIn.length > 0 && <optgroup label="Built-in">{builtIn.map(opt)}</optgroup>}
      </select>
    </label>
  );
}
