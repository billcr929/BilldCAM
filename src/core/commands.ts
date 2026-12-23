// Every change to the document is a command. Views build commands and hand
// them to the store; applyCommand is the only code that makes a new document.
// It is pure: same document + same command = same result, nothing mutated.

import { LAYER_COLORS, type BilldDocument, type Layer, findLayer } from './model';
import { movePoints, transformCurves, type MovePoints, type TransformCurves } from './editCommands';
import { addCurves, deleteCurves, withoutLayerCurves, type AddCurves, type DeleteCurves } from './sketchCommands';
import { applyNodeCommand, tidyImport, type NodeCommand } from './nodeCommands';
import { applyStepCommand, type StepCommand } from './stepCommands';
import { applyCamCommand, type CamCommand } from './camCommands';
import { applyNest, setActiveSheet, type ApplyNest, type SetActiveSheet } from './nestCommand';
import { activeBoard, applyBoardCommand, shareMaterial, type BoardCommand } from './boardCommands';
import { applyInlayCommand, matchBits, type InlayCommand } from './inlayCommands';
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
  | TransformCurves
  | MovePoints
  | StepCommand
  | NodeCommand
  | CamCommand
  | ApplyNest
  | SetActiveSheet
  | BoardCommand
  | InlayCommand
  /** Several commands as one undo step; all of them or none. */
  | { type: 'batch'; commands: readonly Command[] }
  /** Add geometry read from a file on a new layer, as one undo step. */
  | { type: 'importSketch'; layerName: string; points: AddCurves['points']; curves: AddCurves['curves'] };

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

export function applyCommand(doc: BilldDocument, cmd: Command): CommandResult {
  switch (cmd.type) {
    case 'setUnits':
      if (cmd.units !== 'in' && cmd.units !== 'mm') return fail(doc, 'Units must be in or mm');
      return { ok: true, doc: { ...doc, units: cmd.units } };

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

    case 'addCurves':
    case 'deleteCurves': {
      const r = cmd.type === 'addCurves' ? addCurves(doc, cmd) : deleteCurves(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }

    case 'importSketch': {
      const withLayer = applyCommand(doc, { type: 'addLayer', name: cmd.layerName });
      if (!withLayer.ok) return withLayer;
      const r = addCurves(withLayer.doc, { type: 'addCurves', points: cmd.points, curves: cmd.curves }, true);
      return r.ok ? { ok: true, doc: tidyImport(r.doc, r.doc.activeLayerId) } : fail(doc, r.error);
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
      const r = applyNodeCommand(doc, cmd);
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

    case 'transformCurves':
    case 'movePoints': {
      const r = cmd.type === 'transformCurves' ? transformCurves(doc, cmd) : movePoints(doc, cmd);
      return r.ok ? r : fail(doc, r.error);
    }
  }
  return fail(doc, `Unknown command ${(cmd as { type?: unknown }).type}`);
}
