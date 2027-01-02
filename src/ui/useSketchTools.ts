// The dimension, constrain and corner tools: what is picked so far, what is
// under the cursor, and the commands they send. View state only; the model
// holds everything they make.

import { useEffect, useMemo, useState } from 'react';
import { applyCommand, type Command } from '../core/commands';
import { fits, isDimension } from '../core/constraints';
import { canPick, dimensionFor, labelAt, refAt, type DimensionPick } from '../core/dimensionPlace';
import { byDiameter, finishedSketch, sketchCorners } from '../core/fillets';
import { boxOf, dist, inBox, type Vec } from '../core/geometry';
import type { BilldDocument, CornerKind, Dimension, Fillet, GeometricKind } from '../core/model';
import { isSplit } from '../core/areas';
import { regionAt, type Region } from '../core/regions';
import { constrainedGroups, sketchStatus } from '../core/settle';
import { curveAt, grabPoints, pickableCurves } from '../core/sketchQuery';
import type { DocumentStore } from '../core/store';
import { formatLength } from '../core/units';
import { readBox } from '../core/expr';
import { drawnOnly, originalOf } from '../core/patterns';
import { variableLookup } from '../core/variables';
import { CONSTRAINT_BUTTONS, type ConstraintButton } from './constraintKinds';

export type SketchMode = 'dim' | 'con' | 'fil';

/** Takes over clicks on the 2D view while one of these tools is open. `tol` is the pick distance in mm. */
export interface Picker {
  readonly hot: string | null;
  readonly picked: readonly string[];
  onMove(world: Vec | null, tol: number): void;
  onClick(world: Vec, tol: number): void;
  onBox(from: Vec, to: Vec): void;
}

export interface CornerForm {
  /** The fillet being changed, or null for a new one. */
  readonly id: string | null;
  readonly kind: CornerKind;
  readonly size: string;
  readonly into: 'long' | 'short';
  readonly points: ReadonlySet<string>;
}

/** The origin's axes are drawn this many pixels long; picks work in units of the pick distance. */
const AXIS_PER_TOL = 40 / 6;
const CORNER_REACH = 2;

interface Args {
  readonly doc: BilldDocument;
  readonly store: DocumentStore;
  readonly regions: readonly Region[];
  onMessage(text: string): void;
}

export function useSketchTools({ doc, store, regions, onMessage }: Args) {
  const [mode, setMode] = useState<SketchMode | null>(null);
  const [picks, setPicks] = useState<readonly string[]>([]);
  const [hot, setHot] = useState<string | null>(null);
  const [cursor, setCursor] = useState<Vec | null>(null);
  const [button, setButton] = useState<ConstraintButton | null>(null);
  /** The dimension or constraint whose box is open on the drawing. */
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState<CornerForm>({ id: null, kind: 'fillet', size: '', into: 'long', points: new Set() });

  const pickable = useMemo(() => pickableCurves(doc), [doc]);
  const grabs = useMemo(() => (mode === 'dim' || mode === 'con' ? grabPoints(doc) : []), [doc, mode]);
  const corners = useMemo(() => (mode === 'fil' ? sketchCorners(doc) : []), [doc, mode]);
  const { sketch } = doc;

  // Undo or a deleted layer can take away what was picked.
  const exists = (id: string) => id === 'origin' || id === 'xAxis' || id === 'yAxis' || Boolean(sketch.points[id] ?? sketch.curves[id]);
  const live = picks.every(exists) ? picks : picks.filter(exists);
  const points = useMemo(() => {
    const kept = [...form.points].filter((p) => sketch.points[p]);
    return kept.length === form.points.size ? form.points : new Set(kept);
  }, [form.points, sketch]);
  useEffect(() => {
    if (open && !doc.constraints[open]) setOpen(null);
    if (mode === 'fil' && form.id && !doc.fillets.some((f) => f.id === form.id)) setMode(null);
  }, [doc, open, mode, form.id]);

  /** Curves that can still move, and the corners between them: those tied to a dimension or constraint, or all of them while adding some. */
  const free = useMemo((): ReadonlySet<string> => {
    const all = mode === 'dim' || mode === 'con';
    const drawn = drawnOnly(doc);
    const tied = constrainedGroups(drawn).flatMap((g) => g.curves.map((c) => c.id));
    if (!all && tied.length === 0) return new Set();
    const { defined } = sketchStatus(drawn);
    // Copies can move as much as what they are copied from.
    const loose = new Set((all ? Object.keys(drawn.sketch.curves) : tied).filter((id) => !defined.has(id)));
    return new Set(Object.keys(doc.sketch.curves).filter((id) => loose.has(originalOf(doc, id))));
  }, [doc, mode]);

  const send = (cmd: Command): boolean => {
    const err = store.dispatch(cmd);
    if (err) onMessage(err);
    return err === null;
  };

  const start = (next: SketchMode, selected: ReadonlySet<string> = new Set()) => {
    setOpen(null);
    setHot(null);
    setButton(null);
    setMode(next);
    const ids = [...selected].filter((id) => sketch.curves[id]);
    if (next === 'dim') setPicks(ids.length === 1 && canPick(sketch, [], ids[0]!) ? ids : []);
    else if (next === 'con') setPicks(ids);
    else {
      const has = new Set(ids);
      const at = sketchCorners(doc).filter((c) => c.curveIds.every((id) => has.has(id)));
      setPicks([]);
      setForm((f) => ({ ...f, id: null, size: f.size || (doc.units === 'in' ? '0.250' : '6.00'), points: new Set(at.map((c) => originalOf(doc, c.pointId))) }));
    }
  };
  const editFillet = (f: Fillet) => {
    setOpen(null);
    setHot(null);
    setMode('fil');
    setForm({ id: f.id, kind: f.kind, size: f.expr ?? formatLength(byDiameter(f.kind) ? 2 * f.size : f.size, doc.units, false), into: f.into ?? 'long', points: new Set(f.points.map((p) => originalOf(doc, p))) });
  };
  const stop = () => {
    setMode(null);
    setPicks([]);
    setHot(null);
    setOpen(null);
  };
  /** Esc: drop the picks, then the button, then the tool. False when there is nothing to do. */
  const escape = (): boolean => {
    if (open) setOpen(null);
    else if (!mode) return false;
    else if (mode !== 'fil' && live.length > 0) setPicks([]);
    else if (mode === 'con' && button) setButton(null);
    else stop();
    return true;
  };

  // ---- dimension ----

  const pending: DimensionPick | null = mode === 'dim' && cursor ? dimensionFor(sketch, live, cursor) : null;
  /** The dimension being placed, following the cursor. */
  const ghost: Dimension | null = pending && cursor ? { id: '', ...pending, value: null, label: labelAt(sketch, pending, cursor) } : null;

  const place = (d: DimensionPick, at: Vec) => {
    const before = store.getDocument();
    if (!send({ type: 'addDimension', ...d, label: labelAt(sketch, d, at), infer: true, orReference: true })) return;
    setPicks([]);
    const made = Object.values(store.getDocument().constraints).find((c) => !before.constraints[c.id] && isDimension(c)) as Dimension | undefined;
    if (made?.value === null) onMessage('Already set by the others, added as a reference');
    else if (made) setOpen(made.id);
  };

  // ---- constrain ----

  /** What a button would do with several picks: all together, each on its own, or the first with each of the rest. */
  const plan = (b: ConstraintButton, refs: readonly string[]): { kind: GeometricKind; refs: string[] }[] | 'more' | null => {
    const all = fits(sketch, b.kinds, refs);
    if (all !== null) return all === 'more' ? 'more' : [all];
    const done = (sets: string[][]) => {
      const out = sets.map((s) => fits(sketch, b.kinds, s));
      return out.every((r) => r !== null && r !== 'more') ? (out as { kind: GeometricKind; refs: string[] }[]) : null;
    };
    return done(refs.map((r) => [r])) ?? (refs.length > 2 ? done(refs.slice(1).map((r) => [refs[0]!, r])) : null);
  };
  const apply = (list: readonly { kind: GeometricKind; refs: string[] }[]) => {
    for (const c of list) if (!send({ type: 'addConstraint', ...c, infer: true })) break;
    setPicks([]);
  };
  const canUse = (b: ConstraintButton) => live.length === 0 || plan(b, live) !== null;
  const press = (b: ConstraintButton) => {
    const p = live.length > 0 ? plan(b, live) : 'more';
    if (p !== 'more' && p !== null) return apply(p);
    setButton(button?.id === b.id && live.length === 0 ? null : b);
  };
  const canAdd = (id: string): boolean => {
    if (live.includes(id)) return true;
    if (button) return fits(sketch, button.kinds, [...live, id]) !== null;
    return CONSTRAINT_BUTTONS.some((b) => plan(b, [...live, id]) !== null);
  };

  // ---- corners ----

  const typed = useMemo(() => readBox(form.size, 'length', doc.units, variableLookup(doc.variables)), [form.size, doc.units, doc.variables]);
  const expr = typeof typed === 'string' ? undefined : typed.expr;
  const size = typeof typed !== 'string' && typed.value > 0 ? (byDiameter(form.kind) ? typed.value / 2 : typed.value) : null;
  const command = useMemo((): Command | null => {
    if (mode !== 'fil' || points.size === 0 || size === null) return null;
    const body = { kind: form.kind, size, ...(expr ? { expr } : {}), points: [...points], ...(form.kind === 'tbone' ? { into: form.into } : {}) };
    return form.id ? { type: 'setFillet', id: form.id, ...body } : { type: 'addFillet', ...body };
  }, [mode, points, size, expr, form.kind, form.into, form.id]);
  const trial = useMemo(() => (command ? applyCommand(doc, command) : null), [doc, command]);
  const freeShown = useMemo(() => {
    if (free.size === 0) return free;
    const { corners: made } = finishedSketch(trial?.ok ? trial.doc : doc);
    return new Set([...free, ...[...made].filter(([, c]) => c.joins.some((j) => free.has(j))).map(([id]) => id)]);
  }, [free, trial, doc]);
  const cornerError = form.size.trim() && size === null ? (typeof typed === 'string' ? typed : 'Size must be more than zero') : trial && !trial.ok ? trial.error : null;
  const applyCorners = () => {
    if (command && send(command)) stop();
  };
  const removeCorners = () => {
    if (form.id && send({ type: 'deleteFillet', id: form.id })) stop();
  };
  const toggle = (ids: readonly string[]) => {
    if (ids.length === 0) return;
    ids = [...new Set(ids.map((id) => originalOf(doc, id)))];
    const next = new Set(points);
    const drop = ids.every((id) => next.has(id));
    for (const id of ids) if (drop) next.delete(id);
      else next.add(id);
    setForm((f) => ({ ...f, points: next }));
  };
  const cornerAt = (p: Vec, tol: number) => {
    let best: string | null = null;
    let near = tol * CORNER_REACH;
    for (const c of corners) {
      const d = dist(c.p, p);
      if (d <= near) {
        best = c.pointId;
        near = d;
      }
    }
    return best;
  };

  // ---- the canvas ----

  const target = (p: Vec, tol: number): string | null => {
    const curve = curveAt(pickable, p, tol)?.id ?? null;
    if (mode === 'fil') return cornerAt(p, tol) ?? curve;
    return refAt(sketch, grabs, curve, p, tol, tol * AXIS_PER_TOL, mode === 'dim' ? (id) => !live.includes(id) && canPick(sketch, live, id) : canAdd);
  };

  const picker: Picker | undefined = mode
    ? {
        hot,
        picked: live,
        onMove: (p, tol) => {
          setCursor(p);
          setHot(p ? target(p, tol) : null);
        },
        onClick: (p, tol) => {
          setOpen(null);
          const id = target(p, tol);
          if (mode === 'dim') {
            setCursor(p);
            if (id) return setPicks([...live, id]);
            const d = dimensionFor(sketch, live, p);
            if (d) place(d, p);
            else setPicks([]);
          } else if (mode === 'con') {
            if (!id) return;
            if (live.includes(id)) return setPicks(live.filter((x) => x !== id));
            const next = [...live, id];
            const done = button ? fits(sketch, button.kinds, next) : 'more';
            if (done && done !== 'more') apply([done]);
            else setPicks(next);
          } else {
            if (id && sketch.points[id]) {
              // A corner that is already finished, with nothing picked yet: change that one.
              const has = points.size === 0 && !form.id ? doc.fillets.find((f) => f.points.includes(id)) : undefined;
              return has ? editFillet(has) : toggle([id]);
            }
            const area = id ? null : regionAt(regions, p);
            const on = new Set(id ? [id] : (area ? [area.outer, ...area.holes] : []).flatMap((l) => l.curveIds));
            // The curves round an area between crossing lines run on past it; take only the corners on its own outline.
            const split = area && isSplit(area.key) ? [area.outer, ...area.holes] : null;
            const mine = (q: Vec) => !split || split.some((l) => l.polygon.some((v) => dist(v, q) < 0.01));
            toggle(corners.filter((c) => (id ? c.curveIds.some((x) => on.has(x)) : c.curveIds.every((x) => on.has(x)) && mine(c.p))).map((c) => c.pointId));
          }
        },
        onBox: (from, to) => {
          const box = boxOf(from, to);
          if (mode === 'fil') {
            const next = new Set(points);
            for (const c of corners) if (inBox(c.p, box)) next.add(originalOf(doc, c.pointId));
            setForm((f) => ({ ...f, points: next }));
          }
        },
      }
    : undefined;

  return {
    mode,
    start,
    stop,
    escape,
    picker,
    picks: live,
    hot,
    free: freeShown,
    ghost,
    open,
    setOpen,
    send,
    button,
    press,
    canUse,
    form: { ...form, points },
    setForm,
    corners,
    cornerError,
    canApplyCorners: Boolean(trial?.ok),
    applyCorners,
    removeCorners,
    editFillet,
    /** Corners as they would be, shown in both views until Apply. */
    preview: trial?.ok ? trial.doc : null,
  };
}

export type SketchTools = ReturnType<typeof useSketchTools>;
