// Outlines of a greyscale "how much ink is here" field, found between pixels
// instead of along their edges. A soft edge in the picture says where inside
// the pixel the real edge is, so outlines are good to a small part of a pixel.

/** One number per pixel, row by row from the top. 1 is all ink, 0 is none; the edge is at 0.5. */
export interface Field {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

/** A run of points in pixel units, Y down. Pixel (0, 0) covers 0 to 1 both ways. */
export interface Polyline {
  readonly xs: Float64Array;
  readonly ys: Float64Array;
}

const EDGE = 0.5;

/**
 * Every closed outline in the field (marching squares). Outside the picture
 * counts as no ink, so shapes that run off the edge are closed along it. Outer
 * outlines and holes turn opposite ways.
 */
export function outlines(f: Field): Polyline[] {
  const { width: w, height: h, data } = f;
  // Cell (cx, cy) has its corners at the centres of pixels cx-1..cx, cy-1..cy.
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : data[y * w + x]!);
  const cols = w + 1;
  const rows = h + 1;
  // Bits 1 and 2: the outline that enters this cell by that pass has been walked. Saddle cells hold two.
  const done = new Uint8Array(cols * rows);
  const out: Polyline[] = [];

  // Sides of a cell: 0 top, 1 right, 2 bottom, 3 left. Ink is kept on the same hand all the way round.
  const exitSide = (cx: number, cy: number, enter: number): number => {
    const a = at(cx - 1, cy - 1);
    const b = at(cx, cy - 1);
    const c = at(cx, cy);
    const d = at(cx - 1, cy);
    const inside = [a >= EDGE, b >= EDGE, c >= EDGE, d >= EDGE] as const;
    const cross = [inside[0] !== inside[1], inside[1] !== inside[2], inside[2] !== inside[3], inside[3] !== inside[0]] as const;
    if (cross[0] && cross[1] && cross[2] && cross[3]) {
      // A saddle: two outlines pass through. The middle says whether the ink joins up.
      const joined = (a + b + c + d) / 4 >= EDGE;
      const pairTopRight = joined !== inside[1];
      // Either top-right and bottom-left are linked, or top-left and bottom-right.
      return pairTopRight ? [1, 0, 3, 2][enter]! : [3, 2, 1, 0][enter]!;
    }
    for (let s = 0; s < 4; s++) if (s !== enter && cross[s]) return s;
    return enter;
  };
  /** Where the outline crosses a side of a cell. */
  const crossing = (cx: number, cy: number, side: number): [number, number] => {
    const [x0, y0, x1, y1] = [
      [cx - 1, cy - 1, cx, cy - 1],
      [cx, cy - 1, cx, cy],
      [cx - 1, cy, cx, cy],
      [cx - 1, cy - 1, cx - 1, cy],
    ][side] as [number, number, number, number];
    const v0 = at(x0, y0);
    const v1 = at(x1, y1);
    const t = Math.min(1, Math.max(0, (EDGE - v0) / (v1 - v0)));
    return [x0 + (x1 - x0) * t + 0.5, y0 + (y1 - y0) * t + 0.5];
  };

  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      // Every outline crosses some cell's top side going from no ink to ink; start there.
      if (!(at(cx - 1, cy - 1) < EDGE && at(cx, cy - 1) >= EDGE) || done[cy * cols + cx]! & 1) continue;
      const xs: number[] = [];
      const ys: number[] = [];
      let x = cx;
      let y = cy;
      let enter = 0;
      for (;;) {
        if (enter === 0 && at(x - 1, y - 1) < EDGE) {
          if (done[y * cols + x]! & 1) break;
          done[y * cols + x]! |= 1;
        }
        const p = crossing(x, y, enter);
        const n = xs.length;
        if (n === 0 || Math.abs(xs[n - 1]! - p[0]) + Math.abs(ys[n - 1]! - p[1]) > 1e-9) {
          xs.push(p[0]);
          ys.push(p[1]);
        }
        const leave = exitSide(x, y, enter);
        if (leave === 0) y--;
        else if (leave === 1) x++;
        else if (leave === 2) y++;
        else x--;
        enter = (leave + 2) % 4;
      }
      if (xs.length >= 3) out.push({ xs: Float64Array.from(xs), ys: Float64Array.from(ys) });
    }
  }
  return out;
}

/** Signed area of a closed run of points. */
export function areaOf({ xs, ys }: Polyline): number {
  let a = 0;
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) a += xs[j]! * ys[i]! - xs[i]! * ys[j]!;
  return a / 2;
}

/** The same run with points an even `step` apart. A closed run doesn't repeat its first point. */
export function evenSteps(p: Polyline, step: number, closed: boolean): Polyline {
  const n = p.xs.length;
  const m = closed ? n : n - 1;
  let total = 0;
  for (let i = 0; i < m; i++) total += Math.hypot(p.xs[(i + 1) % n]! - p.xs[i]!, p.ys[(i + 1) % n]! - p.ys[i]!);
  const count = Math.max(closed ? 8 : 2, Math.round(total / step) + (closed ? 0 : 1));
  const gap = total / (closed ? count : count - 1);
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  let seg = 0;
  let before = 0;
  let length = Math.hypot(p.xs[1 % n]! - p.xs[0]!, p.ys[1 % n]! - p.ys[0]!);
  for (let k = 0; k < count; k++) {
    const want = gap * k;
    while (seg < m - 1 && before + length < want) {
      before += length;
      seg++;
      length = Math.hypot(p.xs[(seg + 1) % n]! - p.xs[seg]!, p.ys[(seg + 1) % n]! - p.ys[seg]!);
    }
    const t = length > 0 ? Math.min(1, (want - before) / length) : 0;
    xs[k] = p.xs[seg]! + (p.xs[(seg + 1) % n]! - p.xs[seg]!) * t;
    ys[k] = p.ys[seg]! + (p.ys[(seg + 1) % n]! - p.ys[seg]!) * t;
  }
  return { xs, ys };
}
