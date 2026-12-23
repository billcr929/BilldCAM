// Names of closed shapes. A shape as drawn is its curve ids (`C1,C2,C3`). An
// area bounded by crossing lines names pieces of curves by the crossings they
// run between (`C5[C2+|C9-]`, see areas.ts), so it names more curves than the
// ones along its edge.

const PIECE = /^([^[|\]]+)(?:\[([^|\]]*)\|([^|\]]*)\])?$/;
/** A crossing: the other curve, the side, and a count. Copies made by a pattern have `~` in their id too (C4~A9.2). */
const CROSSING = /^(.*)([+\-~]\d*)$/;

const curveOfCrossing = (label: string) => CROSSING.exec(label)?.[1];

/** Every curve a key names, also the ones that only cross its edge. */
export function keyCurves(key: string): string[] {
  const ids = key.split(',').flatMap((name) => {
    const m = PIECE.exec(name);
    return m ? [m[1]!, ...[m[2], m[3]].flatMap((l) => (l ? curveOfCrossing(l) ?? [] : []))] : [name];
  });
  return [...new Set(ids)];
}

/** The curves along a shape's edge. */
export const edgeCurves = (key: string): string[] => [...new Set(key.split(',').map((n) => n.split('[')[0]!))];

/** The same shape with its curves called something else, or null when one has no new name. */
export function mapKey(key: string, to: (id: string) => string | undefined): string | null {
  const names: string[] = [];
  for (const name of key.split(',')) {
    const m = PIECE.exec(name);
    const id = m && to(m[1]!);
    if (!m || id === undefined) return null;
    if (m[2] === undefined || m[3] === undefined) {
      names.push(id!);
      continue;
    }
    const ends: string[] = [];
    for (const label of [m[2], m[3]]) {
      const c = CROSSING.exec(label);
      const other = c ? to(c[1]!) : '';
      if (other === undefined) return null;
      ends.push(c ? other + c[2]! : label);
    }
    names.push(`${id!}[${ends[0]}|${ends[1]}]`);
  }
  return names.sort().join(',');
}

/**
 * A toolpath's key for one hole, by the shape that made it: a cut's own
 * (`hole:S3:C5`), or one a part was extruded around (`hole:around:C5:1`).
 */
export const holeKey = (cuts: readonly string[], shape: string): string => (cuts.length ? `hole:${cuts.join('+')}:${shape}` : `hole:around:${shape}:1`);

/** Holes no single shape made are known by their place, as they all were in older files: `hole:S3:12.5,40`. */
export const isPlace = (s: string): boolean => /^-?[\d.]+,-?[\d.]+$/.test(s);

/** The same hole with its shape renamed; any other key as it is. */
export function mapHoleKey(key: string, to: (shape: string) => string): string {
  const m = /^(hole:(?!around:)[^:]*:|hole:around:)([^:*]+)(:1)?$/.exec(key);
  if (!m || isPlace(m[2]!) || (m[1] === 'hole:around:') !== (m[3] !== undefined)) return key;
  return m[1]! + to(m[2]!) + (m[3] ?? '');
}

/** The shape a hole's key names, if it names one. */
export function holeShape(key: string): string | null {
  let shape: string | null = null;
  mapHoleKey(key, (s) => (shape = s));
  return shape;
}
