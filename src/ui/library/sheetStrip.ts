// A song's notation as one endless line, for the previews in the library. Strips are drawn one at a time, only
// when asked for, and kept, so a long library stays quick to open and to scroll.
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { songToMusicXml } from '../../core/musicxml';
import type { Song } from '../../core/types';

/** A place in the music: score position in quarter beats, and pixels from the left of the strip. */
export type StripPoint = { beat: number; x: number };
export type Strip = { svg: SVGSVGElement; width: number; height: number; points: StripPoint[] };

const ZOOM = 0.62;
/** Pixels, without the scroll bar. */
export const STRIP_HEIGHT = 128;
const MARGIN = 4;
const KEEP = 80;

const cache = new Map<string, { xml: string | undefined; strip: Strip }>();
let queue: Promise<unknown> = Promise.resolve();

/** The strip of a song, or undefined when it was no longer wanted by the time its turn came. */
export function getStrip(song: Song, wanted: () => boolean): Promise<Strip | undefined> {
  const job = queue.then(async () => {
    if (!wanted()) return undefined;
    const hit = cache.get(song.id);
    if (hit && hit.xml === song.musicXml) {
      cache.delete(song.id); // the most recently used stay
      cache.set(song.id, hit);
      return hit.strip;
    }
    await new Promise((r) => setTimeout(r)); // let the page scroll and answer between two strips
    const strip = await draw(song);
    cache.delete(song.id);
    cache.set(song.id, { xml: song.musicXml, strip });
    if (cache.size > KEEP) cache.delete(cache.keys().next().value!);
    return strip;
  });
  queue = job.catch(() => undefined);
  return job;
}

async function draw(song: Song): Promise<Strip> {
  const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:1000px;visibility:hidden';
  document.body.appendChild(host);
  try {
    const osmd = new OpenSheetMusicDisplay(host, {
      autoResize: false,
      backend: 'svg',
      drawTitle: false,
      drawComposer: false,
      drawCredits: false,
      drawPartNames: false,
      drawFingerings: false,
      renderSingleHorizontalStaffline: true,
      disableCursor: true,
    });
    await osmd.load(song.musicXml ?? songToMusicXml(song));
    osmd.Zoom = ZOOM;
    osmd.render();
    const svg = host.querySelector('svg');
    if (!svg) throw new Error('Nothing was drawn.');
    // Cut the white above and below, and shrink music that reaches far above or below its staves.
    const full = svg.getBoundingClientRect().width;
    const box = svg.getBBox();
    const view = svg.viewBox.baseVal;
    const unit = view && view.width ? full / view.width : 1; // pixels per unit inside the drawing
    const drawn = (box.height + 2 * MARGIN) * unit;
    const scale = Math.min(1, STRIP_HEIGHT / drawn);
    const [width, height] = [full * scale, drawn * scale];
    svg.setAttribute('viewBox', `0 ${box.y - MARGIN} ${full / unit} ${box.height + 2 * MARGIN}`);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.style.width = svg.style.height = '';
    svg.remove();
    return { svg, width, height, points: inOrder(stripPoints(osmd, full).map((p) => ({ beat: p.beat, x: p.x * scale }))) };
  } finally {
    host.remove();
  }
}

function stripPoints(osmd: OpenSheetMusicDisplay, width: number): StripPoint[] {
  const unit = 10 * osmd.Zoom;
  const points: StripPoint[] = [];
  for (const c of osmd.GraphicSheet.VerticalGraphicalStaffEntryContainers) {
    const xs = c.StaffEntries.filter(Boolean).map((e) => e.PositionAndShape.AbsolutePosition.x * unit);
    if (xs.length) points.push({ beat: c.AbsoluteTimestamp.RealValue * 4, x: Math.min(...xs) });
  }
  const sheet = osmd.Sheet.SheetEndTimestamp;
  points.push({ beat: sheet.RealValue * 4, x: width });
  return points;
}

/** Only points that move on in both directions, so that a position can be looked up either way. */
export function inOrder(points: StripPoint[]): StripPoint[] {
  const out: StripPoint[] = [];
  for (const p of [...points].sort((a, b) => a.beat - b.beat)) {
    const last = out[out.length - 1];
    if (!last || (p.beat > last.beat && p.x > last.x)) out.push(p);
  }
  return out;
}

/** Pixels from the left at a score position, gliding between the notes. */
export function xAtBeat(points: StripPoint[], beat: number): number {
  if (!points.length) return 0;
  const i = points.findIndex((p) => p.beat > beat);
  if (i === 0) return points[0].x;
  if (i < 0) return points[points.length - 1].x;
  const [a, b] = [points[i - 1], points[i]];
  return a.x + ((beat - a.beat) / (b.beat - a.beat)) * (b.x - a.x);
}

/** The first bar that begins at or right of `x`; the first bar of the piece while the strip is at its start. */
export function barAtX(song: Song, points: StripPoint[], x: number): number {
  const first = song.measures[0]?.index ?? 1;
  if (x < 8) return first;
  return song.measures.find((m) => xAtBeat(points, m.startBeats) >= x)?.index ?? song.measures[song.measures.length - 1]?.index ?? first;
}
