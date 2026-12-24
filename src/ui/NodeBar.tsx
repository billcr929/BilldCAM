// What can be done to the picked nodes, with exact X and Y.

import { useMemo } from 'react';
import type { Command } from '../core/commands';
import { curveEnds, type BilldDocument } from '../core/model';
import { chainsOf, curvesAtPoints } from '../core/nodes';
import { readBox } from '../core/expr';
import { variableLookup } from '../core/variables';
import { SizeBox } from './SelectionBar';

interface Props {
  doc: BilldDocument;
  /** The shapes being edited. */
  curveIds: ReadonlySet<string>;
  nodes: ReadonlySet<string>;
  onNodes(ids: ReadonlySet<string>): void;
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
}

export function NodeBar({ doc, curveIds, nodes, onNodes, dispatch, onError }: Props) {
  const ids = [...nodes];
  const at = useMemo(() => curvesAtPoints(doc.sketch), [doc]);
  const edited = useMemo(() => [...chainsOf(doc, curveIds)].map((id) => doc.sketch.curves[id]!), [doc, curveIds]);
  // Lines and curves with both ends picked.
  const between = edited.filter((c) => curveEnds(c)?.every((e) => nodes.has(e)));
  const joined = ids.some((id) => (at.get(id)?.length ?? 0) > 1);
  const twoEnds = ids.length === 2 && ids.every((id) => at.get(id)?.length === 1);
  const only = ids.length === 1 ? doc.sketch.points[ids[0]!] : undefined;

  const send = (cmd: Command) => {
    const err = dispatch(cmd);
    if (err) onError(err);
    return !err;
  };
  const moveTo = (axis: 'x' | 'y', text: string): string | null => {
    if (!only) return null;
    const read = readBox(text, 'length', doc.units, variableLookup(doc.variables));
    const mm = typeof read === 'string' ? 0 : read.value;
    const err = typeof read === 'string' ? read : dispatch({ type: 'movePoints', moves: [{ id: only.id, x: axis === 'x' ? mm : only.x, y: axis === 'y' ? mm : only.y }] });
    if (err) onError(err);
    return err;
  };
  const button = (label: string, enabled: boolean, run: () => void) => (
    <button className="btn small" disabled={!enabled} onClick={run}>
      {label}
    </button>
  );

  return (
    <div className="tool-opts" role="group" aria-label="Nodes">
      <span className="strong">{edited.length === 0 ? 'Pick a shape' : `${ids.length} node${ids.length === 1 ? '' : 's'}`}</span>
      {only && (
        <>
          <span className="opts-sep" />
          <SizeBox key={`x ${only.id}`} label="X" mm={only.x} units={doc.units} onSet={(t) => moveTo('x', t)} />
          <SizeBox key={`y ${only.id}`} label="Y" mm={only.y} units={doc.units} onSet={(t) => moveTo('y', t)} />
        </>
      )}
      <span className="opts-sep" />
      {button('Add', between.length > 0, () => send({ type: 'insertNodes', at: between.map((c) => ({ curveId: c.id, t: 0.5 })) }))}
      {button('Delete', ids.length > 0, () => send({ type: 'deleteNodes', ids }) && onNodes(new Set()))}
      <span className="opts-sep" />
      {button('Smooth', joined, () => send({ type: 'shapeNodes', ids, to: 'smooth' }))}
      {button('Corner', joined, () => send({ type: 'shapeNodes', ids, to: 'corner' }))}
      {button('Line', between.some((c) => c.kind !== 'line'), () => send({ type: 'convertCurves', ids: between.map((c) => c.id), to: 'line' }))}
      {button('Curve', between.some((c) => c.kind !== 'bezier'), () => send({ type: 'convertCurves', ids: between.map((c) => c.id), to: 'curve' }))}
      <span className="opts-sep" />
      {button('Break', joined, () => send({ type: 'breakNodes', ids }))}
      {twoEnds && button('Join ends', true, () => send({ type: 'joinEnds', a: ids[0]!, b: ids[1]!, how: 'join' }))}
      {twoEnds && button('Add line', true, () => send({ type: 'joinEnds', a: ids[0]!, b: ids[1]!, how: 'line' }))}
    </div>
  );
}
