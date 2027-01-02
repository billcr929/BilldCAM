import { describe, expect, it } from 'vitest';
import { centredStock, rectCommand, run } from '../cam/testJobs';
import { openBoard, setupOf } from './boardCommands';
import { applyCommand, type Command } from './commands';
import { parseDocument, serializeDocument } from './file';
import { plugBoard, workBoard } from './inlayCommands';
import { createDocument, type BilldDocument } from './model';
import { findLoops } from './regions';
import { DocumentStore } from './store';

const LENGTHS = { pocketDepth: 5, glueGap: 0.5, sawGap: 2, clearance: 0.1, thickness: 12 };

function sketch(): { doc: BilldDocument; key: string } {
  const doc = run(createDocument('mm'), rectCommand(-20, -10, 20, 10), { type: 'setStock', stock: centredStock(150, { thickness: { kind: 'custom', t: 19 } }) });
  return { doc, key: findLoops(doc, true)[0]!.key };
}
function job(kind: 'v' | 'straight' = 'v'): BilldDocument {
  const { doc, key } = sketch();
  return run(doc, { type: 'addInlay', kind, shapes: [key], ...LENGTHS });
}
const fails = (doc: BilldDocument, cmd: Command) => {
  const r = applyCommand(doc, cmd);
  return r.ok ? null : r.error;
};
const names = (doc: BilldDocument) => doc.boards!.map((b) => [b.name, setupOf(doc, b).toolpaths.map((t) => t.name)]);

describe('adding an inlay', () => {
  it('gives the plug stock of its own and both halves their toolpaths', () => {
    expect(names(job())).toEqual([
      ['Stock 1', ['Inlay 1 pocket clearing', 'Inlay 1 pocket']],
      ['Inlay 1 plug', ['Inlay 1 plug clearing', 'Inlay 1 plug', 'Inlay 1 cutout']],
    ]);
    expect(names(job('straight'))).toEqual([
      ['Stock 1', ['Inlay 1 pocket']],
      ['Inlay 1 insert', ['Inlay 1 insert']],
    ]);
  });

  it('says what is missing', () => {
    const { doc, key } = sketch();
    const add = (over: object) => fails(doc, { type: 'addInlay', kind: 'v', shapes: [key], ...LENGTHS, ...over });
    expect(add({ shapes: [] })).toBe('Pick the shapes to inlay');
    expect(add({ glueGap: 5 })).toBe('Glue gap must be less than the pocket depth');
    expect(add({ sawGap: 0 })).toBe('Saw gap must be more than zero');
    expect(add({ thickness: NaN })).not.toBeNull();
    const on = job();
    expect(fails(openBoard(on, plugBoard(on, on.inlays![0]!.id)!.id), { type: 'addInlay', kind: 'v', shapes: [key], ...LENGTHS })).toBe('Open the stock to inlay first');
  });

  it('is one undo step', () => {
    const { doc, key } = sketch();
    const store = new DocumentStore(doc);
    expect(store.dispatch({ type: 'addInlay', kind: 'v', shapes: [key], ...LENGTHS })).toBeNull();
    store.undo();
    expect(store.getDocument()).toEqual(doc);
  });

  it('numbers the next one', () => {
    const doc = job();
    const two = run(doc, { type: 'addInlay', kind: 'straight', shapes: doc.inlays![0]!.shapes, ...LENGTHS });
    expect(two.inlays!.map((n) => n.name)).toEqual(['Inlay 1', 'Inlay 2']);
    expect(two.boards!.map((b) => b.name)).toEqual(['Stock 1', 'Inlay 1 plug', 'Inlay 2 insert']);
  });
});

describe('changing an inlay', () => {
  it('changes both halves from one place, whichever stock is open', () => {
    const doc = job();
    const id = doc.inlays![0]!.id;
    for (const on of [workBoard(doc, id)!, plugBoard(doc, id)!]) {
      const next = run(openBoard(doc, on.id), { type: 'updateInlay', id, patch: { pocketDepth: 6, thickness: 15, name: 'Star' } });
      expect(next.inlays![0]).toMatchObject({ pocketDepth: 6, name: 'Star' });
      expect(setupOf(next, plugBoard(next, id)!).stock.thickness).toEqual({ kind: 'custom', t: 15 });
      expect(names(next)).toEqual([
        ['Stock 1', ['Star pocket clearing', 'Star pocket']],
        ['Star plug', ['Star plug clearing', 'Star plug', 'Star cutout']],
      ]);
    }
  });

  it('keeps what the inlay sets out of the toolpaths', () => {
    const doc = job();
    const pocket = doc.toolpaths.find((t) => t.inlay)!;
    expect(fails(doc, { type: 'updateToolpath', id: pocket.id, patch: { cutDepth: 3 } })).toBe('Change it in the inlay');
    expect(fails(doc, { type: 'updateToolpath', id: pocket.id, patch: { op: 'pocket' } })).toBe('Change it in the inlay');
    expect(fails(doc, { type: 'deleteToolpath', id: pocket.id })).toBe('Delete the inlay instead');
    expect(fails(doc, { type: 'updateToolpath', id: pocket.id, patch: { direction: 'conventional' } })).toBeNull();
  });

  it('gives both halves the same V-bit', () => {
    const doc = job();
    const id = doc.inlays![0]!.id;
    const pocket = doc.toolpaths.find((t) => t.inlay)!;
    const other = doc.stock!.material.tools.find((t) => t.type === 'vbit' && t.id !== pocket.toolId)!.id;
    const next = run(doc, { type: 'updateToolpath', id: pocket.id, patch: { toolId: other } });
    expect(setupOf(next, plugBoard(next, id)!).toolpaths.find((t) => t.op === 'vcarve')!.toolId).toBe(other);
  });

  it('follows a shape whose lines are changed', () => {
    const doc = job();
    const [curve] = doc.inlays![0]!.shapes[0]!.split(',');
    const next = run(doc, { type: 'insertNodes', at: [{ curveId: curve!, t: 0.5 }] });
    expect(findLoops(next, true).map((l) => l.key)).toContain(next.inlays![0]!.shapes[0]);
    expect(next.inlays![0]!.shapes[0]).not.toBe(doc.inlays![0]!.shapes[0]);
  });
});

describe('taking an inlay away', () => {
  const { doc: before } = sketch();
  it.each(['pocket', 'plug'] as const)('leaves nothing of it, with the %s open', (open) => {
    const doc = job();
    const id = doc.inlays![0]!.id;
    const on = openBoard(doc, (open === 'plug' ? plugBoard(doc, id) : workBoard(doc, id))!.id);
    const out = run(on, { type: 'deleteInlay', id });
    expect(out.inlays).toBeUndefined();
    expect(out.toolpaths).toEqual([]);
    expect(out.stock).toEqual(before.stock);
    expect(out.boards?.length).toBe(1);
    expect(run(on, { type: 'removeBoard', id: plugBoard(on, id)!.id })).toEqual(out);
  });
  it('goes with the stock it is set into', () => {
    const one = job();
    const { size: _, ...rest } = one.stock!;
    const doc = run(one, { type: 'addBoard', stock: { ...rest, size: { kind: 'box', minX: 400, minY: 0, maxX: 500, maxY: 100 } } });
    const out = run(doc, { type: 'removeBoard', id: workBoard(doc, doc.inlays![0]!.id)!.id });
    expect(out.inlays).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('"inlay"');
  });
});

describe('in the job file', () => {
  it.each(['v', 'straight'] as const)('comes back the same: %s', (kind) => {
    const doc = job(kind);
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
    const plug = openBoard(doc, plugBoard(doc, doc.inlays![0]!.id)!.id);
    expect(parseDocument(serializeDocument(plug))).toEqual(plug);
  });
  it('refuses an inlay without its plug', () => {
    const raw = JSON.parse(serializeDocument(job()));
    const find = (o: Record<string, unknown>): Record<string, unknown> | null => (Array.isArray(o.inlays) ? o : Object.values(o).reduce<Record<string, unknown> | null>((r, v) => r ?? (v && typeof v === 'object' ? find(v as Record<string, unknown>) : null), null));
    const at = find(raw)!;
    at.boards = (at.boards as { inlay?: string }[]).filter((b) => !b.inlay);
    expect(() => parseDocument(JSON.stringify(raw))).toThrow();
  });
});
