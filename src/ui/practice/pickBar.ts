// Which bar was tapped on the notation.
export type Box = { left: number; top: number; width: number; height: number };
export type BarBox = Box & { measure: number };

const gap = (v: number, from: number, size: number) => Math.max(0, from - v, v - from - size);

/** The bar at a point: on the nearest line of music (notes reach above and below the staves), the nearest bar. */
export function barAt(bars: readonly BarBox[], x: number, y: number): number | undefined {
  let best: { bar: BarBox; dx: number; dy: number } | undefined;
  for (const bar of bars) {
    const dx = gap(x, bar.left, bar.width);
    const dy = gap(y, bar.top, bar.height);
    if (!best || dy < best.dy - 0.5 || (dy < best.dy + 0.5 && dx < best.dx)) best = { bar, dx, dy };
  }
  return best && best.dy <= best.bar.height / 2 ? best.bar.measure : undefined;
}
