// JSON shapes Claude returns for one photographed page, and the stitched form used by the review UI.

export type NoteValue = 'whole' | 'half' | 'quarter' | 'eighth' | '16th' | '32nd';
export const NOTE_VALUES: NoteValue[] = ['whole', 'half', 'quarter', 'eighth', '16th', '32nd'];

export type PageEvent = {
  kind: 'note' | 'chord' | 'rest';
  /** Scientific pitch names with key signature and bar accidentals applied, e.g. "F#4". */
  pitches?: string[];
  duration: NoteValue;
  dots: 0 | 1 | 2;
  tuplet?: { actual: number; normal: number };
  tieStart?: boolean;
  voice?: number;
  fingering?: number[];
};

export type PageMeasure = {
  number: number;
  timeSignature?: [number, number];
  keySignatureFifths?: number;
  uncertain?: boolean;
  uncertainReason?: string;
  staves: { right: PageEvent[]; left: PageEvent[] };
};

export type PageHeader = {
  keySignatureFifths: number;
  mode: 'major' | 'minor';
  timeSignature: [number, number];
  tempoText?: string;
  tempoBpm?: number;
  title?: string;
  composer?: string;
};

export type PageReading = { page: PageHeader; measures: PageMeasure[] };

/** A measure after stitching pages together: continuous numbering and effective signatures. */
export type StitchedMeasure = {
  number: number; // continuous, 1-based
  pageIndex: number; // which page it came from
  indexInPage: number; // index into that page's measures array
  printedNumber: number; // number as read from the page
  timeSig: [number, number];
  keyFifths: number;
  timeSigChanged: boolean;
  keyChanged: boolean;
  source: PageMeasure;
};

export type StitchedScore = {
  title?: string;
  composer?: string;
  tempoText?: string;
  tempoBpm?: number;
  keyFifths: number;
  mode: 'major' | 'minor';
  timeSig: [number, number];
  measures: StitchedMeasure[];
};

export type IssueKind = 'duration' | 'range' | 'pitch' | 'uncertain' | 'empty';

export type MeasureIssue = {
  measure: number; // stitched number
  kind: IssueKind;
  staff?: 'right' | 'left';
  voice?: number;
  message: string;
};
