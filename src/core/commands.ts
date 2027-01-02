// Every change to the document is a command. Views build commands and hand
// them to the store; applyCommand is the only code that makes a new document.
// It is pure: same document + same command = same result, nothing mutated.

import { LAYER_COLORS, curvePointIds, type BilldDocument, type Layer, findLayer } from './model';
import { letGo, type MovePoints, type TransformCurves } from './editCommands';
import { addCurves, withoutLayerCurves, type AddCurves, type DeleteCurves } from './sketchCommands';
import { applyNodeCommand, tidyImport, type NodeCommand } from './nodeCommands';
import type { TrimCurve } from './trim';
import { applyStepCommand, type StepCommand } from './stepCommands';
import { applyConstraintCommand, keepSizes, type ConstraintCommand } from './constraintCommands';
import { applyFilletCommand, type FilletCommand } from './fillets';
import { settleDrawn } from './settleDrawn';
import { followSides } from './followSides';
import { sideCurves } from './sides';
import { followFlip } from './flip';
import { applyCamCommand, holdZero, type CamCommand } from './camCommands';
import { applyVariableCommand, variableNamed, type VariableCommand } from './variables';
import { drawnValues, renameEverywhere, settleValues, unitsWritten, whoUses } from './formulas';
import { NAME, plainName } from './expr';
import { applyPatternCommand, drawnOnly, editAroundPatterns, originalOf, patternOf, trimAroundPatterns, nodesAroundPatterns, slimPicks, type PatternCommand } from './patterns';
import { applyNest, setActiveSheet, type ApplyNest, type SetActiveSheet } from './nestCommand';
import { activeBoard, applyBoardCommand, shareMaterial, type BoardCommand } from './boardCommands';
import { applyTextCommand, keepTexts, lettersIn, type TextCommand } from './textCommands';
import { applyInlayCommand, matchBits, type InlayCommand } from './inlayCommands';
import { applyReliefCommand, type ReliefCommand } from './reliefCommands';
import type { Units } from './units';

export type Command =
  | { type: 'setUnits'; units: Units }
  | { type: 'addLayer'; name?: string }
  | { type: 'renameLayer'; id: string; name: string }
  | { type: 'setLayerColor'; id: string; color: string }
  | { type: 'setLayerVisible'; id: string; visible: boolean }
  | { type: 'setLayerLocked'; id: string; locked: boolean }
  | { type: 'setActiveLayer'; id: string }
  | { type: 'moveLayer'; id: string; toIndex: number }
  | { type: 'removeLayer'; id: string }
  | AddCurves
  | DeleteCurves
  | TrimCurve
  | TransformCurves
  | MovePoints
  | StepCommand
  | NodeCommand
  | ConstraintCommand
  | FilletCommand
  | CamCommand
  | VariableCommand
  | PatternCommand
  | ApplyNest
  | SetActiveSheet
  | BoardCommand
  | InlayCommand
  /** Several commands as one undo step; all of them or none. */
  | { type: 'batch'; commands: readonly Command[] }
  | TextCommand
  | ReliefCommand
  /** Add geometry read from a file on a new layer, as one undo step. */
  | { type: 'importSketch'; layerName: string; points: AddCurves['points']; curves: AddCurves['curves'] }
  /** The same for several layers at once, the first on top. */
  | { type: 'importLayers'; layers: readonly { name: string; color?: string; points: AddCurves['points']; curves: AddCurves['curves'] }[] };

export type CommandResult =
  | { ok: true; doc: BilldDocument }
  | { ok: false; doc: BilldDocument; error: string };

/**
 * Commands that only change what is shown are saved in the file but are not
 * undo steps, the same as hiding a layer in VCarve or Fusion.
 */
export function isUndoable(cmd: Command): boolean {
  return cmd.type !== 'setLayerVisible' && cmd.type !== 'setActiveLayer' && cmd.type !== 'setActiveSheet' && cmd.type !== 'setActiveBoard';
}

const HEX = /^#[0-9a-fA-F]{6}$/;

function fail(doc: BilldDocument, error: string): CommandResult {
  return { ok: false, doc, error };
}

function updateLayer(doc: BilldDocument, id: string, patch: Partial<Omit<Layer, 'id'>>): CommandResult {
  if (!findLayer(doc, id)) return fail(doc, `No layer ${id}`);
  return { ok: true, doc: { ...doc, layers: doc.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) } };
}

function uniqueLayerName(doc: BilldDocument): string {
  const names = new Set(doc.layers.map((l) => l.name));
  for (let n = doc.layers.length + 1; ; n++) {
    const name = `Layer ${n}`;
    if (!names.has(name)) return name;
  }
}

const LETTERS = 'Part of text; convert it to shapes first';

/** Run a command, then bring every number that comes from an equation up to date, and the sketch in line with its dimensions and constraints. */
export function applyCommand(doc: BilldDocument, cmd: Command): CommandResult {
  if (cmd.type === 'transformCurves') {
    // Shapes that only share a point come apart first, so the rest sees a plain move.
    const apart = letGo(doc, { ...cmd, ids: cmd.ids.filter((id) => !patternOf(doc, id)) });
    if (apart !== doc) {
      const r = change(apart, cmd);
      return r.ok ? r : fail(doc, r.error);
    }
  }
  return change(doc, cmd);
}

function change(doc: BilldDocument, cmd: Command): CommandResult {
  const r = run(doc, cmd);
  if (!r.ok || r.doc === doc) return r;
  const held = keepsSides(doc, r.doc, cmd);
  if (held) return fail(doc, held);
  const named = keepNames(doc, r.doc);
  if (typeof named === 'string') return fail(doc, named);
  // A change that would leave a box with a value it can't take is refused, so the job always builds.
  const settled = settleValues(named);
  if (typeof settled === 'string') return fail(doc, settled);
  const values = drawnValues(settled);
  if (typeof values === 'string') return fail(doc, values);
  const next = settleDrawn(doc, settled, values, cmd.type === 'movePoints' ? { dragged: cmd.moves.map((m) => m.id) } : {});
  if (typeof next === 'string') return fail(doc, next);
  const stood = settleSides(next);
  if (typeof stood === 'string') return fail(doc, stood);
  const { stock } = stood;
  if ((cmd.type === 'addBoard' || cmd.type === 'setStock') && stock?.size.kind === 'side' && stock.size.w === 0) return fail(doc, 'Pick a straight edge of a part');
  const done = holdZero(doc, keepTexts(doc, slimPicks(stood), cmd));
  if (cmd.type !== 'transformCurves' || cmd.m[0] * cmd.m[3] - cmd.m[1] * cmd.m[2] >= 0) return { ok: true, doc: done };
  // The areas a part is built from may have new names now, so its sides are looked at again.
  const flipped = settleSides(followFlip(doc, done, cmd.ids, cmd.m));
  return typeof flipped === 'string' ? fail(doc, flipped) : { ok: true, doc: flipped };
}

/** Side setups follow their part, and what is dimensioned from them follows in turn. */
function settleSides(doc: BilldDocument): BilldDocument | string {
  for (let k = 0; k < 4; k++) {
    const next = followSides(doc);
    if (next.sketch === doc.sketch) return next;
    const again = settleDrawn(next, { ...next, sketch: { ...next.sketch } }, []);
    if (typeof again === 'string') return again;
    doc = again;
  }
  return 'A part can’t be dimensioned from its own side setup';
}

/** The lines that show a part from the side can't be changed by themselves. */
function keepsSides(before: BilldDocument, after: BilldDocument, cmd: Command): string | null {
  if (cmd.type === 'moveBoard' || before.sketch === after.sketch) return null;
  const { points, curves } = after.sketch;
  for (const id of sideCurves(after)) {
    const c = before.sketch.curves[id];
    const now = curves[id];
    if (!c) continue;
    const same = now && curvePointIds(c).every((p, i) => {
      const [was, is] = [before.sketch.points[p]!, points[curvePointIds(now)[i]!]];
      return is && Math.abs(was.x - is.x) < 1e-6 && Math.abs(was.y - is.y) < 1e-6;
    });
    if (!same) return 'It shows the side of a part; change the part';
  }
  return null;
}

/** Equations follow a variable or step that was renamed; one that is in use can't be deleted or given an unusable name. */
function keepNames(before: BilldDocument, after: BilldDocument): BilldDocument | string {
  let doc = after;
  for (const list of ['variables', 'steps'] as const) {
    if (before[list] === after[list]) continue;
    const now = new Map<string, string>(after[list].map((x) => [x.id, x.name]));
    for (const { id, name } of before[list]) {
      const next = now.get(id);
      if (next === name) continue;
      if (list === 'steps' && next !== undefined && variableNamed(after, next)) return `${next} is already a variable`;
      const users = whoUses(before, name).filter((u) => u !== name);
      if (users.length === 0) continue;
      // A deleted step turns the toolpaths that used it red; a deleted variable would take numbers away everywhere.
      if (next === undefined) {
        if (list === 'variables') return `${name} is used by ${users.join(', ')}`;
        continue;
      }
      if (!NAME.test(next.replace(/\s+/g, ''))) return `${name} is used by ${users.join(', ')}; use only letters, numbers and _`;
      if (plainName(next) !== plainName(name) || list === 'variables') doc = renameEverywhere(doc, name, next);
    }
  }
  return doc;
}

function run(doc: BilldDocument, cmd: Command): CommandResult {
  switch (cmd.type) {
    case 'setUnits':
      if (cmd.units !== 'in' && cmd.units !== 'mm') return fail(doc, 'Units must be in or mm');
      if (cmd.units === doc.units) return { ok: true, doc };
      return { ok: true, doc: { ...unitsWritten(doc), units: cmd.units } };

    case 'addLayer': {
      const id = `L${doc.nextId}`;
      const name = cmd.name?.trim() || uniqueLayerName(doc);
      const color = LAYER_COLORS[doc.layers.length % LAYER_COLORS.length] ?? LAYER_COLORS[0];
      const layer: Layer = { id, name, color, visible: true, locked: false };
      return {
        ok: true,
        doc: { ...doc, layers: [layer, ...doc.layers], activeLayerId: id, nextId: doc.nextId + 1 },
      };
    }

    case 'renameLayer': {
      const name = cmd.name.trim();
      if (!name) return fail(doc, 'Layer name is empty');
      return updateLayer(doc, cmd.id, { name });
    }

    case 'setLayerColor':
      if (!HEX.test(cmd.color)) return fail(doc, `Bad colour ${cmd.color}`);
      return updateLayer(doc, cmd.id, { color: cmd.color.toUpperCase() });

    case 'setLayerVisible':
      return updateLayer(doc, cmd.id, { visible: cmd.visible });

    case 'setLayerLocked':
      return updateLayer(doc, cmd.id, { locked: cmd.locked });

    case 'setActiveLayer':
      if (!findLayer(doc, cmd.id)) return fail(doc, `No layer ${cmd.id}`);
      return { ok: true, doc: { ...doc, activeLayerId: cmd.id } };

    case 'moveLayer': {
      const from = doc.layers.findIndex((l) => l.id === cmd.id);
      if (from < 0) return fail(doc, `No layer ${cmd.id}`);
      const to = Math.max(0, Math.min(doc.layers.length - 1, Math.trunc(cmd.toIndex)));
      if (to === from) return fail(doc, 'Layer is already there');
      const layers = [...doc.layers];
      const [moved] = layers.splice(from, 1);
      layers.splice(to, 0, moved as Layer);
      return { ok: true, doc: { ...doc, layers } };
    }

    case 'removeLayer': {
      if (!findLayer(doc, cmd.id)) return fail(doc, `No layer ${cmd.id}`);
      if (doc.layers.length === 1) return fail(doc, 'A job needs at least one layer');
      const index = doc.layers.findIndex((l) => l.id === cmd.id);
      const layers = doc.layers.filter((l) => l.id !== cmd.id);
      let activeLayerId = doc.activeLayerId;
      if (activeLayerId === cmd.id) {
        activeLayerId = (layers[Math.min(index, layers.length - 1)] as Layer).id;
      }
      return { ok: true, doc: { ...doc, layers, activeLayerId, sketch: withoutLayerCurves(doc.sketch, cmd.id) } };
    }

    case 'addCurves': {
      const r = addCurves(doc, cmd);
      if (!r.ok) return fail(doc, r.error);
      if (!cmd.sizes) return r;
      const made = Object.keys(r.doc.sketch.curves).filter((id) => !doc.sketch.curves[id]);
      const bad = cmd.sizes.some((s) => !r.doc.sketch.curves[made[s.curve] ?? '']);
      if (bad) return fail(doc, 'A size needs a curve');
      const base = drawnOnly(r.doc);
      const sized = keepSizes(base, made, cmd.sizes);
      return { ok: true, doc: sized === base ? r.doc : sized };
    }

    case 'trimCurve': {
      const r = trimAroundPatterns(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'importSketch': {
      const withLayer = run(doc, { type: 'addLayer', name: cmd.layerName });
      if (!withLayer.ok) return withLayer;
      const r = addCurves(withLayer.doc, { type: 'addCurves', points: cmd.points, curves: cmd.curves }, true);
      return r.ok ? { ok: true, doc: tidyImport(r.doc, r.doc.activeLayerId) } : fail(doc, r.error);
    }

    case 'importLayers': {
      if (cmd.layers.length === 0) return fail(doc, 'Nothing to add');
      let next = doc;
      // Each new layer goes on top of the list, so add the last one first.
      for (const l of [...cmd.layers].reverse()) {
        const r = applyCommand(next, { type: 'importSketch', layerName: l.name, points: l.points, curves: l.curves });
        if (!r.ok) return fail(doc, r.error);
        next = r.doc;
        if (l.color === undefined) continue;
        const c = applyCommand(next, { type: 'setLayerColor', id: next.activeLayerId, color: l.color });
        if (!c.ok) return fail(doc, c.error);
        next = c.doc;
      }
      return { ok: true, doc: next };
    }

    case 'addStep':
    case 'updateStep':
    case 'renameStep':
    case 'setStepEnabled':
    case 'moveStep':
    case 'deleteStep': {
      const r = applyStepCommand(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'closeGaps':
    case 'closeChain':
    case 'joinEnds':
    case 'insertNodes':
    case 'deleteNodes':
    case 'breakNodes':
    case 'shapeNodes':
    case 'convertCurves': {
      const base = nodesAroundPatterns(doc, cmd);
      if (typeof base === 'string') return fail(doc, base);
      const r = applyNodeCommand(base.doc, base.cmd);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'addConstraint':
    case 'addDimension':
    case 'setDimension':
    case 'setDimensionReference':
    case 'moveDimension':
    case 'deleteConstraints': {
      const copy = 'refs' in cmd ? cmd.refs.map((id) => patternOf(doc, id)).find((p) => p) : undefined;
      if (copy) return fail(doc, `Part of ${copy.name}; edit the original`);
      if ('refs' in cmd && lettersIn(doc, cmd.refs)) return fail(doc, LETTERS);
      const base = drawnOnly(doc);
      const r = applyConstraintCommand(base, cmd);
      return r.ok ? { ok: true, doc: r.doc === base ? doc : r.doc } : fail(doc, r.error);
    }

    case 'addFillet':
    case 'setFillet':
    case 'deleteFillet': {
      // A corner of a copy stands for the one it was made from, and all its copies.
      const own = 'points' in cmd && cmd.points ? { ...cmd, points: cmd.points.map((id) => originalOf(doc, id)) } : cmd;
      if ('points' in own && own.points && lettersIn(doc, own.points)) return fail(doc, LETTERS);
      const r = applyFilletCommand(drawnOnly(doc), own);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'setText':
    case 'textToShapes': {
      const r = applyTextCommand(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'setStock':
    case 'clearStock':
    case 'acceptToolpaths':
    case 'addToolpath':
    case 'updateToolpath':
    case 'saveToBit':
    case 'moveToolpath':
    case 'setClearing':
    case 'setRest':
    case 'restoreToolpath':
    case 'deleteToolpath': {
      const r = applyCamCommand(doc, cmd);
      if (!r.ok) return fail(doc, r.error);
      const out = shareMaterial(cmd.type === 'updateToolpath' && cmd.patch.toolId ? matchBits(r.doc, cmd.id) : r.doc, doc.stock?.material);
      const board = activeBoard(out);
      if (cmd.type !== 'setStock' || cmd.boardName === undefined || !board) return { ok: true, doc: out };
      return applyCommand(out, { type: 'renameBoard', id: board.id, name: cmd.boardName });
    }

    case 'batch': {
      let out = doc;
      for (const c of cmd.commands) {
        const r = applyCommand(out, c);
        if (!r.ok) return fail(doc, r.error);
        out = r.doc;
      }
      return { ok: true, doc: out };
    }

    case 'splitSheets':
    case 'addBoard':
    case 'setActiveBoard':
    case 'renameBoard':
    case 'removeBoard':
    case 'moveBoard': {
      const r = applyBoardCommand(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'addVariable':
    case 'updateVariable':
    case 'deleteVariable': {
      const r = applyVariableCommand(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'addPattern':
    case 'updatePattern':
    case 'renamePattern':
    case 'deletePattern': {
      const r = applyPatternCommand(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'addInlay':
    case 'updateInlay':
    case 'deleteInlay': {
      const r = applyInlayCommand(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'applyNest':
    case 'setActiveSheet': {
      const r = cmd.type === 'applyNest' ? applyNest(doc, cmd) : setActiveSheet(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'addRelief':
    case 'updateRelief':
    case 'deleteRelief': {
      const r = applyReliefCommand(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'transformCurves':
    case 'movePoints':
    case 'deleteCurves': {
      const r = editAroundPatterns(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }
  }
  return fail(doc, `Unknown command ${(cmd as { type?: unknown }).type}`);
}
