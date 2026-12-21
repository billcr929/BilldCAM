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
