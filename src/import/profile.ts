// The small part of PureCut's profile type that its SVG and DXF readers use.
// A profile is a start point and a list of segments; each segment ends at `to`.
// Imported profiles are turned into BilldCAM sketch curves by toSketch.ts.

export type Units = 'mm' | 'inch';

export const MM_PER_INCH = 25.4;

export interface Point {
  x: number;
  y: number;
}

export interface LineSegment {
  type: 'line';
  to: Point;
}

export interface ArcSegment {
  type: 'arc';
  to: Point;
  center: Point;
  clockwise: boolean;
}

export interface BezierSegment {
  type: 'bezier';
  to: Point;
  control1: Point;
  control2: Point;
}

export interface CircleSegment {
  type: 'circle';
  center: Point;
  to: Point;
  clockwise: boolean;
}

export type Segment = LineSegment | ArcSegment | BezierSegment | CircleSegment;

export interface SketchProfile {
  start: Point;
  segments: Segment[];
  closed: boolean;
}

export function convertLength(value: number, from: Units, to: Units): number {
  if (from === to) return value;
  return from === 'mm' ? value / MM_PER_INCH : value * MM_PER_INCH;
}

export function circleProfile(cx: number, cy: number, r: number): SketchProfile {
  const start = { x: cx + r, y: cy };
  return { start, segments: [{ type: 'circle', center: { x: cx, y: cy }, to: start, clockwise: true }], closed: true };
}

export function polygonProfile(points: Point[]): SketchProfile {
  const start = points[0] ?? { x: 0, y: 0 };
  return {
    start,
    segments: [...points.slice(1).map((to) => ({ type: 'line' as const, to })), { type: 'line' as const, to: start }],
    closed: true,
  };
}

export function segmentEndPoint(seg: Segment, profileStart: Point): Point {
  return seg.type === 'circle' ? profileStart : seg.to;
}
