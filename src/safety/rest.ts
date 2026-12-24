// Made-up jobs with rest machining: a smaller bit behind the pockets of a job
// from jobs.ts. Then the toolpaths it relied on are changed, moved, turned off
// or deleted, as a user might, without touching the small bit's own.

import { takesRest } from '../core/camCommands';
import type { Toolpath } from '../core/model';
import { planCam } from '../cam/plan';
import { makeJob, run, type Job } from './jobs';
import { Rand } from './shapes';

export function makeRestJob(seed: number): Job {
  const job = makeJob(seed);
  const r = new Rand(seed * 104729 + 71);
  const notes = [...job.notes];
  let doc = job.doc;
  const stock = doc.stock!;

  // Two small bits beside the job's own three.
  const small = [1.5875, r.pick([2, 3.175])].map((diameter, i) => ({ id: `s${i}`, name: `Small ${i + 1}`, type: 'flat' as const, diameter, flutes: 2, number: 11 + i }));
  const rates = small.map(({ id }) => {
    const feed = r.num(400, 4000);
    return { toolId: id, rpm: r.int(80, 240) * 100, feed, plunge: r.num(0.1, 1) * feed, stepdown: r.num(0.5, 5), stepover: r.num(0.08, 0.9) };
  });
  doc = run(doc, { type: 'setStock', stock: { ...stock, material: { ...stock.material, tools: [...stock.material.tools, ...small], cuts: [...stock.material.cuts, ...rates] } } });
  const bits = doc.stock!.material.tools;

  for (const t of doc.toolpaths.filter(takesRest)) {
    if (planCam(doc).features.find((f) => f.key === t.key)?.kind === 'surface') continue;
    doc = run(doc, { type: 'setRest', id: t.id, toolId: r.pick(small).id });
    const own = doc.toolpaths.find((x) => x.rest === t.id)!;
    const patch: Record<string, unknown> = {};
    if (r.chance(0.3)) patch.plungeStraight = true;
    else if (r.chance(0.4)) patch.rampAngle = r.num(0.5, 45);
    if (r.chance(0.4)) patch.direction = 'conventional';
    if (Object.keys(patch).length) doc = run(doc, { type: 'updateToolpath', id: own.id, patch: patch as Partial<Toolpath> });

    // What it relied on changes.
    const change = r.pick(['nothing', 'nothing', 'off', 'bit', 'numbers', 'finish', 'shallow', 'moved'] as const);
    notes.push(`rest behind ${t.name}, then ${change}`);
    if (change === 'off') doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { enabled: false } });
    if (change === 'bit') doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { toolId: r.pick(bits).id } });
    if (change === 'numbers') doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { stepdown: r.num(0.5, 8), stepover: r.num(0.08, 0.9) } });
    if (change === 'finish') doc = run(doc, { type: 'updateToolpath', id: t.id, patch: { sideFinish: { passes: r.int(1, 3), step: r.num(0.05, 0.6), reverse: false }, bottomFinish: { passes: r.int(1, 2), leave: r.num(0, 1), stepover: r.num(0.1, 0.6) } } });
    if (change === 'moved') doc = run(doc, { type: 'moveToolpath', id: own.id, to: r.int(0, doc.toolpaths.length - 1) });
    if (change === 'shallow') {
      // Another toolpath takes only the top of the pocket, and the pocket's own is off.
      const row = planCam(doc).rows.find((x) => x.toolpath!.id === t.id)!;
      const cut = row.feature && job.cuts.find((c) => row.feature!.stepIds.includes(c.stepId));
      const box = planCam(doc).stock;
      if (cut && cut.floor !== -Infinity && typeof box !== 'string') {
        doc = run(
          doc,
          { type: 'updateToolpath', id: t.id, patch: { enabled: false } },
          { type: 'addToolpath', toolpath: { name: `Shallow ${doc.toolpaths.length}`, op: 'pocket', toolId: r.pick(bits).id, direction: 'climb', tabs: 0, enabled: true, shapes: [cut.key], cutDepth: (box.top - cut.floor) * r.num(0.2, 0.9) } },
        );
        // It would take an island standing in the pocket too.
        if (planCam(doc).rows.some((x) => x.spec.name.startsWith('Shallow') && x.error)) notes.push('shallow one refused');
      }
    }
  }
  // Anything refused is deleted, as the user would, until the job can be saved.
  for (let bad = planCam(doc).rows.find((x) => x.error); bad; bad = planCam(doc).rows.find((x) => x.error)) {
    notes.push(`refused: ${bad.spec.name}: ${bad.error}`);
    doc = run(doc, { type: 'deleteToolpath', id: bad.toolpath!.id });
  }
  return { ...job, doc, notes };
}
