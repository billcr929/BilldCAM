// Turning the board over. Everything on the second face is worked out with the
// board as it lies on the table then: the same model, turned half a turn about
// the stock's middle line. The turned stock takes up exactly the space it did
// before, so toolpaths, checks and G-code need to know nothing about sides.
//
// Turning twice gives back what you started with, so the same functions go
// both ways.

import type { Path64, Paths64 } from 'clipper2-ts';
import type { Side, Stock } from '../core/model';
import { SCALE, flipModel, type BuiltModel } from '../core/solid';
import type { Move } from './moves';
import type { StockBox } from './stock';

export interface Turn {
  /** The coordinate that is mirrored: x when turned left to right, y front to back. */
  readonly axis: 'x' | 'y';
  /** mm: a turned x (or y) is `sum` minus the old one, and a turned height `zSum` minus the old one. */
  readonly sum: number;
  readonly zSum: number;
}

export const SIDES: readonly Side[] = ['top', 'bottom'];
export const otherSide = (s: Side): Side => (s === 'top' ? 'bottom' : 'top');

export function turnOf(turn: 'leftRight' | 'frontBack', box: Pick<StockBox, 'minX' | 'maxX' | 'minY' | 'maxY' | 'bottom' | 'top'>): Turn {
  const zSum = box.bottom + box.top;
  return turn === 'leftRight' ? { axis: 'x', sum: box.minX + box.maxX, zSum } : { axis: 'y', sum: box.minY + box.maxY, zSum };
}

export function turnXY<P extends { readonly x: number; readonly y: number }>(p: P, t: Turn): P {
  return t.axis === 'x' ? { ...p, x: t.sum - p.x } : { ...p, y: t.sum - p.y };
}

export function turnMoves(moves: readonly Move[], t: Turn): Move[] {
  return moves.map((m) => ({ ...turnXY(m, t), z: t.zSum - m.z }));
}

/** Mirror areas. Each path is also run backwards, so outlines stay counter-clockwise and holes clockwise. */
export function turnPaths(paths: Paths64, t: Turn): Paths64 {
  const sum = Math.round(t.sum * SCALE);
  return paths.map((p): Path64 => p.map((q) => (t.axis === 'x' ? { x: sum - q.x, y: q.y } : { x: q.x, y: sum - q.y })).reverse());
}

export function turnModel(model: BuiltModel, t: Turn): BuiltModel {
  const m = flipModel(model, t.zSum);
  return { ...m, slabs: m.slabs.map((s) => ({ ...s, paths: turnPaths(s.paths as Paths64, t) })) };
}

/** Where the pins stand. They are on the line the board turns about, so this holds for both faces. */
export function pinCentres(stock: Stock, box: Pick<StockBox, 'minX' | 'maxX' | 'minY' | 'maxY'>): { x: number; y: number }[] {
  const two = stock.twoSided;
  if (!two?.pins) return [];
  const { near, far } = two.pins;
  const x = (box.minX + box.maxX) / 2;
  const y = (box.minY + box.maxY) / 2;
  return two.turn === 'leftRight'
    ? [{ x, y: box.minY + near }, { x, y: box.maxY - far }]
    : [{ x: box.minX + near, y }, { x: box.maxX - far, y }];
}

/** Round areas around points, for pins. */
export function discs(centres: readonly { x: number; y: number }[], r: number): Paths64 {
  return centres.map((c) =>
    Array.from({ length: 180 }, (_, i) => ({ x: Math.round((c.x + r * Math.cos((i * Math.PI) / 90)) * SCALE), y: Math.round((c.y + r * Math.sin((i * Math.PI) / 90)) * SCALE) })),
  );
}

/**
 * The stock as it lies when each face is cut, each in its own coordinates.
 *
 * An X/Y zero on a corner, edge or the centre is taken as the board lies for
 * the first face; one on the sketch is that spot on the board. For the second
 * face the machine's zero stays put when pins hold the board, and otherwise
 * moves with the board, so it is set again on the same corner and the board's
 * exact size doesn't matter.
 *
 * `rest` is how far the first face was cut down all over (its own height),
 * which is what the board lies on afterwards.
 */
export function sideBoxes(stock: Stock, box: StockBox, t: Turn, rest: number = box.top): Record<Side, StockBox> {
  const two = stock.twoSided!;
  const second = otherSide(two.first);
  const spot = { x: box.zero.x, y: box.zero.y };
  const firstZero = stock.xyZero.kind === 'anchor' || two.first === 'top' ? spot : turnXY(spot, t);
  const secondZero = two.pins ? firstZero : turnXY(firstZero, t);
  const bottom = t.zSum - rest;
  const zeroZ = (b: number) => (stock.zZero === 'top' ? box.top : b);
  return {
    [two.first]: { ...box, zero: { ...firstZero, z: zeroZ(box.bottom) } },
    [second]: { ...box, bottom, zero: { ...secondZero, z: zeroZ(bottom) } },
  } as Record<Side, StockBox>;
}

/**
 * Where the machine's zero is on the board as it is drawn, right way up, when
 * `side` is cut. `turned` is set when the board lies turned over then.
 */
export function zeroOnBoard(stock: Stock, box: StockBox, side: Side): { readonly at: StockBox['zero']; readonly turned: Turn | null } {
  if (!stock.twoSided) return { at: box.zero, turned: null };
  const turn = turnOf(stock.twoSided.turn, box);
  const { zero } = sideBoxes(stock, box, turn)[side];
  return side === 'top' ? { at: zero, turned: null } : { at: { ...turnXY(zero, turn), z: turn.zSum - zero.z }, turned: turn };
}
