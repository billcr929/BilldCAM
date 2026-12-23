import { describe, expect, it, vi } from 'vitest';
import { AreaMemo, corners, remember } from './memo';

const square = (x: number, s: number) => [[{ x, y: 0 }, { x: x + s, y: 0 }, { x: x + s, y: s }, { x, y: s }]];

describe('remember', () => {
  it('works things out again only when what they depend on is another object, and drops the longest unused', () => {
    const work = vi.fn((o: { n: number }) => ({ twice: o.n * 2 }));
    const f = remember(2, (o: { n: number }) => [o], work);
    const [a, b, c] = [{ n: 1 }, { n: 1 }, { n: 3 }];
    expect(f(a)).toBe(f(a));
    f(b);
    f(a);
    expect(work).toHaveBeenCalledTimes(2);
    f(c); // drops b
    f(a);
    expect(work).toHaveBeenCalledTimes(3);
    f(b);
    expect(work).toHaveBeenCalledTimes(4);
  });
});

describe('AreaMemo', () => {
  it('knows an area by its corners, and tells apart another question, number or area', () => {
    const memo = new AreaMemo(1000);
    const work = vi.fn(() => square(0, 1));
    const ask = (op: string, ...areas: ReturnType<typeof square>[]) => memo.ask(op, areas, work, corners);
    expect(ask('grow 1', square(0, 5))).toBe(ask('grow 1', square(0, 5)));
    expect(work).toHaveBeenCalledTimes(1);
    ask('grow 2', square(0, 5));
    ask('grow 1', square(1, 5));
    ask('grow 1', square(0, 5), square(0, 5));
    ask('grow 1', [...square(0, 5), ...square(0, 5)]);
    expect(work).toHaveBeenCalledTimes(5);
  });

  it('keeps no more than it is allowed, dropping the longest unused', () => {
    const memo = new AreaMemo(24);
    const work = vi.fn(() => square(0, 1));
    const ask = (x: number) => memo.ask('op', [square(x, 5)], work, corners);
    for (const x of [1, 2, 3, 1]) ask(x);
    expect(work).toHaveBeenCalledTimes(3);
    ask(4); // drops 2
    ask(1);
    ask(3);
    expect(work).toHaveBeenCalledTimes(4);
    ask(2);
    expect(work).toHaveBeenCalledTimes(5);
  });
});
