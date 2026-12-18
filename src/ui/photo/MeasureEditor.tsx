import { useState } from 'react';
import type { MeasureIssue, NoteValue, PageEvent, PageMeasure, StitchedMeasure } from '../../photo/types';
import { NOTE_VALUES } from '../../photo/types';
import { parsePitchName } from '../../photo/notation';

type Props = {
  sm: StitchedMeasure;
  issues: MeasureIssue[];
  onChange(next: PageMeasure): void;
  onPlay(): void;
};

const STAFF_LABEL = { right: 'Right hand', left: 'Left hand' } as const;

function withPitches(e: PageEvent, pitches: string[]): PageEvent {
  const kind = pitches.length === 0 ? 'rest' : pitches.length === 1 ? 'note' : 'chord';
  const next: PageEvent = { ...e, kind };
  if (kind === 'rest') {
    delete next.pitches;
    delete next.tieStart;
    delete next.fingering;
  } else {
    next.pitches = pitches;
    if (next.fingering && next.fingering.length !== pitches.length) delete next.fingering;
  }
  return next;
}

/** Text input that commits on blur / Enter, so typing "C4 E4" isn't fought by re-rendering. Keyed by value to reset. */
function PitchInput({ value, onCommit, invalid }: { value: string; onCommit(v: string): void; invalid: boolean }) {
  const [draft, setDraft] = useState(value);
  return (
    <input
      className={`pi-pitch${invalid ? ' pi-invalid' : ''}`}
      value={draft}
      placeholder="rest"
      aria-label="Pitches (space separated, empty for a rest)"
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

export function MeasureEditor({ sm, issues, onChange, onPlay }: Props) {
  const m = sm.source;
  const flagged = issues.length > 0;
  const badPitch = (name: string) => {
    const midi = parsePitchName(name);
    return midi === null || midi < 21 || midi > 108;
  };

  const setStaff = (staff: 'right' | 'left', events: PageEvent[]) => onChange({ ...m, staves: { ...m.staves, [staff]: events } });
  const setEvent = (staff: 'right' | 'left', i: number, e: PageEvent) => setStaff(staff, m.staves[staff].map((x, j) => (j === i ? e : x)));

  return (
    <section className={`pi-measure${flagged ? ' pi-flagged' : ''}`} id={`pi-m-${sm.number}`}>
      <header className="pi-row">
        <strong>Bar {sm.number}</strong>
        {sm.printedNumber !== sm.number && <span className="pi-muted">(printed {sm.printedNumber})</span>}
        <span className="pi-muted">
          {sm.timeSig[0]}/{sm.timeSig[1]}
          {sm.timeSigChanged ? ' (new)' : ''}
          {sm.keyChanged ? ` · key ${sm.keyFifths > 0 ? `${sm.keyFifths}♯` : sm.keyFifths < 0 ? `${-sm.keyFifths}♭` : '♮'}` : ''}
        </span>
        <span className="pi-spacer" />
        {m.uncertain && (
          <button type="button" className="pi-btn pi-btn-quiet" onClick={() => onChange({ ...m, uncertain: false, uncertainReason: undefined })} title="Mark as checked">
            Looks right
          </button>
        )}
        <button type="button" className="pi-btn" onClick={onPlay}>
          ▶ Play bar
        </button>
      </header>
      {flagged && (
        <ul className="pi-issues">
          {issues.map((i, k) => (
            <li key={k}>{i.message}</li>
          ))}
        </ul>
      )}
      {(['right', 'left'] as const).map((staff) => (
        <div key={staff} className="pi-staff">
          <div className="pi-staff-label">{STAFF_LABEL[staff]}</div>
          <div className="pi-events">
            {m.staves[staff].map((e, i) => (
              <div key={i} className="pi-event">
                <PitchInput
                  key={(e.pitches ?? []).join(' ')}
                  value={(e.pitches ?? []).join(' ')}
                  invalid={(e.pitches ?? []).some(badPitch)}
                  onCommit={(v) => setEvent(staff, i, withPitches(e, v.split(/[\s,]+/).filter(Boolean)))}
                />
                <select aria-label="Duration" value={e.duration} onChange={(ev) => setEvent(staff, i, { ...e, duration: ev.target.value as NoteValue })}>
                  {NOTE_VALUES.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                <select aria-label="Dots" value={e.dots} onChange={(ev) => setEvent(staff, i, { ...e, dots: Number(ev.target.value) as 0 | 1 | 2 })}>
                  <option value={0}>no dot</option>
                  <option value={1}>dotted</option>
                  <option value={2}>double dot</option>
                </select>
                {e.tuplet && (
                  <span className="pi-muted" title="Tuplet">
                    {e.tuplet.actual}:{e.tuplet.normal}
                  </span>
                )}
                {e.kind !== 'rest' && (
                  <label className="pi-check" title="Tied to the next note">
                    <input type="checkbox" checked={!!e.tieStart} onChange={(ev) => setEvent(staff, i, { ...e, tieStart: ev.target.checked || undefined })} />
                    tie
                  </label>
                )}
                {e.voice !== undefined && (
                  <label className="pi-check" title="Voice">
                    v
                    <input
                      type="number"
                      min={1}
                      max={4}
                      value={e.voice}
                      onChange={(ev) => setEvent(staff, i, { ...e, voice: Math.max(1, Number(ev.target.value) || 1) })}
                    />
                  </label>
                )}
                <button type="button" className="pi-btn pi-btn-icon" aria-label="Remove event" title="Remove" onClick={() => setStaff(staff, m.staves[staff].filter((_, j) => j !== i))}>
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              className="pi-btn pi-btn-quiet"
              onClick={() => {
                const last = m.staves[staff][m.staves[staff].length - 1];
                const add: PageEvent = { kind: 'rest', duration: last?.duration ?? 'quarter', dots: 0 };
                if (last?.voice !== undefined) add.voice = last.voice;
                setStaff(staff, [...m.staves[staff], add]);
              }}
            >
              + event
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
