// Stroke icons drawn on a 24 x 24 grid, from the approved screens.
export const ICONS = {
  select: 'M5 3l12 9-5 1-2 5z',
  nodes: 'M4 17C8 5 16 5 20 17M2 15h4v4H2zM18 15h4v4h-4zM10 6h4v4h-4z',
  line: 'M4 20L20 4',
  arc: 'M4 18a12 12 0 0 1 16-12',
  circle: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18',
  rect: 'M4 6h16v12H4z',
  poly: 'M12 3l8 6-3 10H7L4 9z',
  curve: 'M3 17c4-12 8 4 18-10',
  text: 'M5 6V4h14v2M12 4v16M9 20h6',
  dim: 'M4 8v8M20 8v8M4 12h16',
  con: 'M7 7a3 3 0 1 0 0.1 0M17 17a3 3 0 1 0 0.1 0M9 9l6 6',
  off: 'M4 4h10v10H4zM8 8h12v12H8z',
  fil: 'M4 20V12a8 8 0 0 1 8-8h8',
  trim: 'M6 4l12 16M4 12h16',
  pat: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  table: 'M3 5h18v14H3zM3 10h18M3 14.5h18M10 5v14',
  ext: 'M4 16l8 4 8-4M12 4v12M8 8l4-4 4 4',
  cut: 'M4 8l8-4 8 4M12 8v12M8 16l4 4 4-4',
  carve: 'M4 6h16l-8 14z',
  nest: 'M3 4h18v16H3zM6 7h6v10H6zM15 7h3v3h-3zM15 13h3v4h-3z',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6',
  eyeOff: 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3 3.6M6.6 6.6C3.8 8.4 2 12 2 12s4 7 10 7c1.7 0 3.2-.5 4.5-1.2',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z',
  unlock: 'M7 11V8a5 5 0 0 1 9.6-2M5 11h14v10H5z',
  close: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  vars: 'M8 4c-3 4-3 12 0 16M16 4c3 4 3 12 0 16M10 9l4 6M14 9l-4 6',
  feats: 'M4 6h16M4 12h16M4 18h16',
  cam: 'M3 4h18v16H3zM15 4v16',
  cHorizontal: 'M4 12h16',
  cVertical: 'M12 4v16',
  cCoincident: 'M4 20l8-8M12 12l8 4M12 8.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7',
  cParallel: 'M5 20L13 4M11 20L19 4',
  cPerpendicular: 'M12 4v16M4 20h16',
  cCollinear: 'M3 21L10 14M14 10L21 3M11.5 12.5l1-1',
  cEqual: 'M5 9h14M5 15h14',
  cTangent: 'M3 20h18M12 6a7 7 0 1 0 0 14a7 7 0 1 0 0-14',
  cConcentric: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8',
  cMidpoint: 'M3 18h18M12 7l4.5 8h-9z',
  cSymmetric: 'M12 3v18M8 7l-5 5 5 5zM16 7l5 5-5 5z',
  play: 'M7 4l13 8-13 8z',
  pause: 'M8 5v14M16 5v14',
  prev: 'M6 5v14M19 5L9 12l10 7z',
  next: 'M18 5v14M5 5l10 7-10 7z',
  home: 'M3 11l9-7 9 7M6 9v11h12V9',
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16, width = 1.8, color = 'currentColor' }: { name: IconName; size?: number; width?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}
