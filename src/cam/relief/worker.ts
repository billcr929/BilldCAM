// Runs the slow 3D work outside the window's own thread, so the app stays
// quick: reading STL files, 3D toolpaths, and simulating long programs.

import { simulateRun } from '../simulateJob';
import { carve } from './job';
import { packResult, unpackJob, unpackResult, type FromWorker, type ToWorker } from './messages';
import { readStl } from './stl';

const say = (m: FromWorker, hand: Transferable[] = []) => (self as unknown as { postMessage(m: FromWorker, t: Transferable[]): void }).postMessage(m, hand);

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  try {
    if (m.kind === 'stl') {
      const r = readStl(m.data);
      if (typeof r === 'string') say({ kind: 'failed', text: r });
      else say({ kind: 'stl', ...r }, [r.mesh.verts.buffer, r.mesh.tris.buffer]);
    } else if (m.kind === 'simulate') {
      const r = simulateRun({ ...m, job: m.job && unpackJob(m.job) });
      if (typeof r === 'string') say({ kind: 'failed', text: r });
      else say({ kind: 'simulated', grid: m.grid, hits: r.hits }, [m.grid.h.buffer]);
    } else {
      let last = 0;
      carve(
        m,
        new Map(m.known.map(([k, p]) => [k, unpackResult(p)])),
        (op, r) => {
          const p = packResult(r);
          say({ kind: 'carved', key: op.key, result: p }, [p.at.buffer, p.kinds.buffer]);
        },
        (op, done) => {
          if (Date.now() - last < 150) return;
          last = Date.now();
          say({ kind: 'progress', key: op.key, done });
        },
      );
      say({ kind: 'finished' });
    }
  } catch (err) {
    say({ kind: 'failed', text: err instanceof Error ? err.message : String(err) });
  }
};
