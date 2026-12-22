import { describe, expect, it } from 'vitest';
import { exportBoards, exportGcode } from '../cam/export';
import { planCam } from '../cam/plan';
import { twoBoards } from './boards';
import { verify } from './verify';

/** For a long run: SAFETY_JOBS=300 SAFETY_SEED=5000 npx vitest run src/safety/boards */
const JOBS = Number(process.env.SAFETY_JOBS ?? 4);
const SEED = Number(process.env.SAFETY_SEED ?? 1);

/** Every number in a program, in order, and everything else around them. Names in brackets don't count. */
const read = (text: string) => {
  const bare = text.replace(/\([^)]*\)/g, '');
  return { words: bare.replace(/-?\d+\.\d+/g, '#'), numbers: (bare.match(/-?\d+\.\d+/g) ?? []).map(Number) };
};

describe('two boards in one job', () => {
  it.each(Array.from({ length: JOBS }, (_, i) => SEED + i))('job %i: each board cuts like it would alone', (seed) => {
    const { doc, jobs, alone } = twoBoards(seed);
    jobs.forEach((job, k) => {
      if (!job.doc.toolpaths.some((t) => t.enabled)) return;
      const got = exportGcode(job.doc, planCam(job.doc), 'x', job.mode);
      const want = exportGcode(alone[k]!.doc, planCam(alone[k]!.doc), 'x', job.mode);
      if (typeof got === 'string' || typeof want === 'string') throw new Error(`board ${k + 1}: ${String(got).slice(0, 200)}`);
      expect(got.map((f) => f.name)).toEqual(want.map((f) => f.name));
      const { issues } = verify(job);
      const before = new Set(verify(alone[k]!).issues.map((i) => i.fault));
      expect(issues.filter((i) => !before.has(i.fault)), job.notes.join('\n')).toEqual([]);
      if (k > 0) return;
      got.forEach((f, i) => {
        const [g, w] = [read(f.text), read(want[i]!.text)];
        expect(g.words).toBe(w.words);
        expect(Math.max(0, ...g.numbers.map((v, j) => Math.abs(v - w.numbers[j]!)))).toBeLessThan(0.002);
      });
    });
    if (jobs.every((j) => j.doc.toolpaths.some((t) => t.enabled))) {
      const all = exportBoards(doc, 'x', 'single');
      expect(Array.isArray(all) && all.map((f) => f.name)).toEqual(['x-first.tap', 'x-second.tap']);
    }
  }, 60_000);
});
