// All lengths in the model are stored in millimetres.
// Units only change how numbers are shown and typed.

export type Units = 'in' | 'mm';

export const MM_PER_INCH = 25.4;

export function toMm(value: number, units: Units): number {
  return units === 'in' ? value * MM_PER_INCH : value;
}

export function fromMm(mm: number, units: Units): number {
  return units === 'in' ? mm / MM_PER_INCH : mm;
}

/** Inches show 3 decimals, millimetres 2, matching the screens Bill approved. */
export function formatLength(mm: number, units: Units, withUnit = true): string {
  const v = fromMm(mm, units);
  const text = units === 'in' ? v.toFixed(3) : v.toFixed(2);
  const clean = text === '-0.000' || text === '-0.00' ? text.slice(1) : text;
  if (!withUnit) return clean;
  return units === 'in' ? `${clean}"` : `${clean} mm`;
}

/**
 * Read a typed length in the user's units and return mm, or null if it isn't one.
 * Accepts decimals (1.5), fractions (3/4, 1 1/2, 1-1/2 typed tight) and an explicit unit
 * that overrides the job's: 2", 2in, 50mm, 5cm.
 */
export function parseLength(text: string, units: Units): number | null {
  let t = text.trim().toLowerCase();
  let u: Units | 'cm' = units;
  const unit = /(mm|cm|in|"|inch|inches)$/.exec(t);
  if (unit) {
    const s = unit[1]!;
    u = s === 'mm' ? 'mm' : s === 'cm' ? 'cm' : 'in';
    t = t.slice(0, -s.length).trim();
  }
  const v = parseNumber(t);
  if (v === null) return null;
  return u === 'cm' ? v * 10 : toMm(v, u);
}

/**
 * A plain number, a fraction, or a whole number and a fraction. A hyphen joins
 * the two only when typed tight before a proper fraction: 1-1/2 is one and a
 * half, 1 - 1/2 is a sum (see expr.ts).
 */
export function parseNumber(text: string): number | null {
  const t = text.trim();
  if (/^[-+]?(\d+\.?\d*|\.\d+)$/.test(t)) return Number(t);
  const m = /^([-+])?(?:(\d+)(\s+|-))?(\d+)\s*\/\s*(\d+)$/.exec(t);
  if (!m) return null;
  const den = Number(m[5]);
  if (den === 0 || (m[3] === '-' && Number(m[4]) >= den)) return null;
  const v = Number(m[2] ?? 0) + Number(m[4]) / den;
  return m[1] === '-' ? -v : v;
}
