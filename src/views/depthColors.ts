// Colours for the depth shading in the 2D view. Depth is measured down from
// the highest point of the model, so the top is 0 and deeper is bigger.

export type DepthMode = 'off' | 'grey' | 'heat';

/** `t` is 0 at the top of the model and 1 at its deepest visible floor. */
export function depthColor(mode: Exclude<DepthMode, 'off'>, t: number): string {
  const k = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
  if (mode === 'grey') {
    // Darker is deeper: from a light grey at the top to a mid grey at the bottom, on which lines still show.
    const l = Math.round(88 - k * 36);
    return `hsl(0 0% ${l}%)`;
  }
  // Heat map: blue at the top, through green and yellow, to red at the deepest.
  const hue = Math.round(220 - k * 220);
  return `hsl(${hue} 70% 55%)`;
}

/** Where a height sits between the top (0) and the deepest floor (1). */
export function depthT(z: number, zTop: number, zLow: number): number {
  return zTop - zLow < 1e-9 ? 0 : (zTop - z) / (zTop - zLow);
}
