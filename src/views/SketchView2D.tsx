// The 2D view. It only draws the model and sends commands.
// Pan: middle or right mouse drag, or Space + left drag. Zoom: mouse wheel.
// Select tool: click, Shift-click, or drag a box (left to right = fully inside,
// right to left = touching). Drag a curve to move the selection, drag an end
// or centre point to reshape. Drawing tools: click points, or click once and
// type sizes; Esc cancels.

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { applyCommand, type Command } from '../core/commands';
import { lettingGo, scaleAbout, stretchAbout, translate } from '../core/editCommands';
import { add, arcThrough, dist, sub, type Box, type Vec } from '../core/geometry';
import { curveEnds, curvePointIds, type BilldDocument } from '../core/model';
import type { AddCurves } from '../core/sketchCommands';
import { isSplit, shapePicker } from '../core/areas';
import { trimmableCurves, trimPreview } from '../core/trim';
import { connectedChain, findLoops, regionAt, shapeAndInside, type Region } from '../core/regions';
import {
  curveAt,
  boundsOf,
  curvesInBox,
  grabPoints,
  resolveCurve,
  pickableCurves,
  pointAt,
  snap,
  sketchBounds,
  snapTargets,
  visibleCurves,
  type ResolvedCurve,
  type SnapTarget,
} from '../core/sketchQuery';
import { formatLength } from '../core/units';
import { readBox } from '../core/expr';
import { ShapeWays } from '../ui/ShapeWays';
import { NumField, whole as wholeNumber, redBox } from '../ui/fields';
import { variableLookup } from '../core/variables';
import { patternWith } from '../core/patterns';
import { chooseGrid, fitBox, homeCamera, pan, screenToWorld, worldToScreen, zoomAt, type Camera2D, type Size } from './camera2d';
import {
  buildCommand,
  chainReach,
  isDrawTool,
  type FieldExprs,
  type FieldValues,
  type Pick,
  type PreviewShape,
  type ToolField,
  type ToolId,
  type ToolOptions,
} from './tools';
import { SHAPE_MODES, modeClicks, modeCommand, modeFields, modeOf, modePick, modePreview, modeReadout, modeSizes, modeValues, type ModePick } from './shapeModes';
import { jobBounds } from '../cam/stock';
import { theme } from '../ui/theme';
import type { Shape } from '../core/solid';
import { useNodeEdit, drawOpenEnds, type NodeMode } from './nodeEdit';
import { openEnds } from '../core/nodes';
import { depthColor, depthT, type DepthMode } from './depthColors';
import { drawReliefs, onRelief } from './reliefImage';
import { drawBrush, drawTrace, type TraceOverlay } from './traceOverlay';
import { boardMoved, drawCamOverlay, labelAt, type BoardLabel, type CamOverlay, type CamPick } from './camOverlay';

/** Selection entries for areas are the area's key with this in front; the rest are curve ids. */
export { AREA } from '../core/picks';
import { AREA } from '../core/picks';

export interface ViewHandle {
  home(): void;
  /** Show this box (mm), with the same margin as the empty home view. */
  fit(minX: number, minY: number, maxX: number, maxY: number): void;
  /** Show the whole drawing, if some of it is out of view. */
  reveal(b: Box): void;
  /**
   * Before another tool takes over: draw the shape whose sizes are typed. False
   * when it can't be drawn yet; the box that stops it is red and has the cursor.
   */
  finish(): boolean;
}

interface Props {
  doc: BilldDocument;
  tool: ToolId;
  options: ToolOptions;
  onOptions(options: ToolOptions): void;
  selection: ReadonlySet<string>;
  /** Which point of what is dragged lands on snaps: 0 to 1 across and up its box. */
  dragFrom: { readonly fx: number; readonly fy: number };
  /** Closed areas of the sketch, worked out by the app from the model. */
  regions: readonly Region[];
  /** The sketch with a pattern being set up; its copies (`dashed`) are drawn dashed. */
  preview?: { readonly doc: BilldDocument; readonly dashed: ReadonlySet<string> } | null;
  /** New curves to show dashed before they are added (offset preview). */
  ghost?: AddCurves | null;
  /** Draw them solid: text is too fine to read in dashes. */
  ghostSolid?: boolean;
  snapToGrid: boolean;
  /** Sizes typed while drawing stay on the shape as dimensions. */
  keepSizes: boolean;
  onSelect(ids: ReadonlySet<string>): void;
  /** Send a command to the model. Returns an error message if it was refused. */
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
  /** Esc with nothing in progress: go back to Select. */
  onToolDone(): void;
  /** Offset is open: a drag sets its distance (cursor position in mm), a click still picks shapes. */
  offsetMode?: boolean;
  onOffsetDrag?(world: Vec): void;
  /** Board names on the canvas: a click opens the board, a drag moves it. Absent while they can't be used. */
  boardLabels?: {
    onOpen(l: BoardLabel): void;
    /** The move as a command, or why it can't go there. `dropped` is false while still dragging. */
    move(id: string, dx: number, dy: number, dropped: boolean): Command | string;
  };
  /** Right-click menu actions the app carries out. */
  onOffset?(): void;
  /** Repeat what is picked, or change the pattern it belongs to. */
  onPattern?(id: string | null): void;
  onBuild?(kind: 'extrude' | 'cut' | 'carve'): void;
  /** Toolpaths the right-click menu offers; `run` gets what to cut (curve ids and areas). */
  toolpathItems?: readonly { readonly label: string; run(picked: ReadonlySet<string>): void }[];
  onNodes?(): void;
  onCloseShapes?(): void;
  onEditText?(id: string): void;
  /** Mark the open ends of these curves instead of the picked ones. */
  markOpen?: readonly string[] | null;
  /** Set while shapes are edited node by node: clicks and drags work on nodes instead. */
  nodeMode?: NodeMode | null;
  /** A build step is open: clicks only pick shapes and areas for it, so no resize handles. */
  picking?: boolean;
  /** Set while a face is being picked: a left click reports where it landed instead of selecting. */
  onPickPoint?(world: Vec): void;
  /** A tool that takes its own picks: it gets the clicks, drag boxes and cursor moves. `tol` is the pick distance in mm. */
  picker?: {
    readonly hot: string | null;
    readonly picked: readonly string[];
    onMove(world: Vec | null, tol: number): void;
    onClick(world: Vec, tol: number): void;
    onBox(from: Vec, to: Vec): void;
  };
  /** The document to draw instead, while a change is being tried out. */
  trial?: BilldDocument | null;
  /** Curves that can still move, drawn in blue. */
  free?: ReadonlySet<string>;
  /** Drawn over the sketch, in the same view. */
  overlay?(shown: BilldDocument, cam: Camera2D, size: Size): ReactNode;
  /** Depth shading: the model seen from above, each flat area at its height. */
  depth?: { mode: DepthMode; levels: readonly { z: number; shapes: readonly Shape[] }[]; layers: readonly { z: number; shapes: readonly Shape[] }[] } | null;
  /** CAM: stock outline, X/Y zero and toolpaths drawn over the sketch. */
  camOverlay?: CamOverlay | null;
  /** CAM picking: clicks pick a point or drag out a rectangle instead of selecting. */
  camPick?: CamPick | null;
  /** A picture being traced and the shapes found so far. */
  trace?: TraceOverlay | null;
  /** The 3D model picked (its id): a click picks one, and a picked one can be dragged. */
  relief?: string | null;
  onRelief?(id: string | null): void;
  ref?: Ref<ViewHandle>;
}

/** Snap and pick distance, in screen pixels. */
const SNAP_PX = 10;
const PICK_PX = 6;
/** How far off a shape the sizes typed for it are written, in screen pixels. */
const SIZE_GAP = 26;
const DRAG_PX = 4;
/** With more curves picked than this, a drag moves the artwork; ends and handles stay out of the way. */
const DETAIL_MAX = 24;
/** How far the resize handles sit outside the selection's box, in screen pixels. */
const HANDLE_GAP = 9;

/** A resize handle: which side of the box it is on, -1 / 0 / 1 across and up. */
interface Handle {
  hx: -1 | 0 | 1;
  hy: -1 | 0 | 1;
}
const HANDLES: Handle[] = [
  { hx: -1, hy: -1 },
  { hx: 0, hy: -1 },
  { hx: 1, hy: -1 },
  { hx: 1, hy: 0 },
  { hx: 1, hy: 1 },
  { hx: 0, hy: 1 },
  { hx: -1, hy: 1 },
  { hx: -1, hy: 0 },
];

/** Where a handle sits on a world box (mm), before it is pushed outward on screen. */
function handleAt(b: Box, h: Handle): Vec {
  const pick = (k: number, lo: number, hi: number) => (k < 0 ? lo : k > 0 ? hi : (lo + hi) / 2);
  return [pick(h.hx, b.minX, b.maxX), pick(h.hy, b.minY, b.maxY)];
}

/**
 * The transform for dragging handle `h` of box `b` to `p`: the opposite side stays put.
 * Corners, and any handle when circles or arcs are picked, scale evenly; side handles stretch one way.
 */
export function handleDrag(b: Box, h: Handle, p: Vec, even: boolean) {
  const anchor = handleAt(b, { hx: (-h.hx as Handle['hx']), hy: (-h.hy as Handle['hy']) });
  const from = handleAt(b, h);
  const MIN = 0.01;
  const ratio = (i: 0 | 1) => {
    const span = from[i] - anchor[i];
    return Math.abs(span) < 1e-9 ? 1 : (p[i] - anchor[i]) / span;
  };
  if (h.hx !== 0 && h.hy !== 0) {
    // Corner: how far along the diagonal the pointer is.
    const d = sub(from, anchor);
    const k = Math.max(MIN, ((p[0] - anchor[0]) * d[0] + (p[1] - anchor[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1] || 1));
    return scaleAbout(anchor, k);
  }
  const k = Math.max(MIN, h.hx !== 0 ? ratio(0) : ratio(1));
  if (even) return scaleAbout(anchor, k);
  return h.hx !== 0 ? stretchAbout(anchor, k, 1) : stretchAbout(anchor, 1, k);
}

interface Hover {
  world: Vec;
  screen: Vec;
  snapped: SnapTarget | null;
  curveId: string | null;
  areaKey: string | null;
}

/** What a left-button press in the Select tool turns into once the mouse moves. */
type Press =
  | { kind: 'box'; screen: Vec; world: Vec }
  | { kind: 'point'; screen: Vec; world: Vec; pointId: string; moved: boolean }
  /** `base`: the point of what is dragged that lands on snaps, chosen in the selection bar. */
  | { kind: 'move'; screen: Vec; world: Vec; base: Vec; ids: string[]; snaps: readonly SnapTarget[]; moved: boolean }
  | { kind: 'resize'; screen: Vec; world: Vec; ids: string[]; box: Box; handle: Handle; even: boolean; grab: Vec; moved: boolean }
  | { kind: 'radius'; screen: Vec; world: Vec; id: string; center: Vec; r: number; moved: boolean }
  | { kind: 'offset'; screen: Vec; world: Vec; moved: boolean }
  | { kind: 'relief'; screen: Vec; world: Vec; grab: Vec; id: string; from: Vec; moved: boolean }
  | { kind: 'camRect'; screen: Vec; world: Vec }
  | { kind: 'brush'; screen: Vec; points: Vec[]; moved: boolean }
  | { kind: 'board'; screen: Vec; world: Vec; label: BoardLabel; by: Vec; moved: boolean };

export function SketchView2D(props: Props) {
  const { doc, tool, options, onOptions, selection, regions, ghost, snapToGrid, onSelect, dispatch, onError, onToolDone, ref } = props;
  const { preview: patternPreview, onPattern } = props;
  const { offsetMode, onOffsetDrag, onOffset, onBuild, toolpathItems, onNodes, onCloseShapes, depth, picker, trial, free, camOverlay, camPick } = props;
  const [menu, setMenu] = useState<{ x: number; y: number; curveId: string | null; area: string | null } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fieldRefs = useRef<(HTMLInputElement | null)[]>([]);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [cam, setCam] = useState<Camera2D | null>(null);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [hover, setHover] = useState<Hover | null>(null);
  const [box, setBox] = useState<{ from: Vec; to: Vec } | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  /** Size boxes that were refused, with what was in them. */
  const [refused, setRefused] = useState<Record<string, { text: string; why: string }>>({});
  /** A move or point drag in progress: the command it will send on release. */
  const [dragCmd, setDragCmd] = useState<Command | null>(null);
  /** A pan in progress. A right button that never moves opens the menu instead. */
  const drag = useRef<{ x: number; y: number; button: number; startX: number; startY: number } | null>(null);
  const press = useRef<Press | null>(null);
  const spaceDown = useRef(false);
  /** The clicks of the chain of lines being drawn, and which one the next line starts from. */
  const chain = useRef<{ picks: readonly Pick[]; at: number }>({ picks: [], at: 0 });
  const menuRef = useRef<HTMLDivElement>(null);
  /** The parts of the picture that stay the same while the mouse moves. */
  const drawing = useRef(new KeptPicture());
  const overlay = useRef(new KeptPicture());

  // While dragging, draw what the model would look like after the drop.
  const shown = useMemo(() => {
    if (!dragCmd) return patternPreview?.doc ?? trial ?? doc;
    const r = applyCommand(doc, dragCmd);
    return r.ok ? r.doc : doc;
  }, [doc, dragCmd, patternPreview, trial]);

  const targets = useMemo(() => snapTargets(doc), [doc]);
  const pickable = useMemo(() => pickableCurves(doc), [doc]);
  // Areas whose outline can be clicked (not on a locked layer).
  const pickableRegions = useMemo(() => {
    const ok = new Set(pickable.map((c) => c.id));
    return regions.filter((r) => r.outer.curveIds.every((id) => ok.has(id)));
  }, [regions, pickable]);
  /** Curve ids the selection stands for, with picked areas turned into their outlines. */
  const selectedCurveIds = (): string[] => {
    const ids = new Set<string>();
    const byKey = new Map(regions.map((r) => [r.key, r]));
    for (const id of selection) {
      if (!id.startsWith(AREA)) ids.add(id);
      else if (!isSplit(id)) for (const c of byKey.get(id.slice(AREA.length))?.outer.curveIds ?? []) ids.add(c);
    }
    return [...ids];
  };
  const pickedIds = useMemo(selectedCurveIds, [selection, regions]);
  const pickedSet = useMemo(() => new Set(pickedIds), [pickedIds]);
  /** The text each curve belongs to. Text is picked, moved and sized as one thing. */
  const textAt = useMemo(() => new Map(doc.texts.flatMap((t) => t.curves.map((id) => [id, t] as const))), [doc.texts]);
  const whole = (id: string): readonly string[] => textAt.get(id)?.curves ?? [id];
  const textPicked = pickedIds.some((id) => textAt.has(id));
  const detailed = pickedIds.length <= DETAIL_MAX && !textPicked;
  const grabs = useMemo(() => (detailed ? grabPoints(doc, selection) : []), [doc, selection, detailed]);
  const gaps = useMemo(() => openEnds(shown, props.markOpen ?? pickedIds), [shown, pickedIds, props.markOpen]);

  /** The selection's box, as it is and as a drag is changing it. */
  const boxIn = (from: BilldDocument): Box | null =>
    boundsOf(
      pickedIds
        .map((id) => from.sketch.curves[id])
        .filter((c) => c !== undefined)
        .map((c) => resolveCurve(from.sketch, c)),
    );
  const docBox = useMemo(() => boxIn(doc), [doc, pickedIds]);
  const shownBox = useMemo(() => (shown === doc ? docBox : boxIn(shown)), [shown, doc, docBox, pickedIds]);
  /** The point a drag of what is in this box goes by. */
  const dragBase = (b: Box): Vec => [b.minX + (b.maxX - b.minX) * props.dragFrom.fx, b.minY + (b.maxY - b.minY) * props.dragFrom.fy];
  const handleSpots = (b: Box): { h: Handle; s: Vec }[] => {
    if (!cam) return [];
    return HANDLES.map((h) => {
      const [x, y] = worldToScreen(cam, size, ...handleAt(b, h));
      // Screen Y points down, so "up" on the box is minus on screen.
      return { h, s: [x + h.hx * HANDLE_GAP, y - h.hy * HANDLE_GAP] as Vec };
    });
  };
  const fresh = useMemo(() => {
    const r = ghost ? applyCommand(doc, ghost) : null;
    return r?.ok ? visibleCurves(r.doc).filter((c) => !doc.sketch.curves[c.id]) : [];
  }, [doc, ghost]);
  /** Trim works on what is drawn, rounded corners too. */
  const trimmable = useMemo(() => (tool === 'trim' ? trimmableCurves(doc) : []), [tool, doc]);
  /** Trim: the curve under the cursor and the piece of it a click would remove. */
  const trimTarget = useMemo(() => {
    if (tool !== 'trim' || !hover || !cam) return null;
    const c = curveAt(trimmable, hover.world, PICK_PX / cam.scale);
    const piece = c && trimPreview(doc, c.id, hover.world, 0.05 / cam.scale);
    return c && piece ? { id: c.id, piece } : null;
  }, [tool, hover, cam, trimmable, doc]);
  // Shapes a CAM pick can land on.
  const pickingShape = camPick?.kind === 'shape';
  const shapeAt = useMemo(() => (pickingShape ? shapePicker(doc) : null), [pickingShape, doc]);
  const showHandles = tool === 'select' && !offsetMode && !props.picking && !props.nodeMode && !picker && selection.size > 0;

  // A new tool starts fresh.
  useEffect(() => {
    setPicks([]);
    setFields({});
  }, [tool]);

  // Track the canvas size. It is measured once before the first paint, so a click
  // can't arrive while the view has no camera yet and be lost.
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // First real size: start at the home view, or at a box asked for before the view had a size.
  const pendingFit = useRef<[number, number, number, number] | null>(null);
  const sizeRef = useRef(size);
  const finish = useRef<() => boolean>(() => true);
  sizeRef.current = size;
  useEffect(() => {
    if (cam || size.width === 0 || size.height === 0) return;
    const b = pendingFit.current;
    // A box asked for since this render wins over the home view.
    setCam((c) => c ?? (b ? fitBox(size, ...b) : homeCamera(size, doc.units)));
  }, [cam, size, doc.units]);

  // Home: fit the drawing and the stock, or the empty 12" x 12" area when there is neither.
  const home = useCallback(() => {
    if (size.width === 0) return;
    const b = jobBounds(doc);
    setCam(b ? fitBox(size, b.minX, b.minY, b.maxX, b.maxY, 100) : homeCamera(size, doc.units));
  }, [size, doc]);
  useImperativeHandle(
    ref,
    () => ({
      home,
      fit: (minX, minY, maxX, maxY) => {
        // The latest size, not the one this handle was made with: it may have been made before the first measure.
        const now = sizeRef.current;
        if (now.width > 0 && now.height > 0) setCam(fitBox(now, minX, minY, maxX, maxY));
        else pendingFit.current = [minX, minY, maxX, maxY];
      },
      reveal: (b) => {
        const now = sizeRef.current;
        if (now.width === 0 || now.height === 0) pendingFit.current = [b.minX, b.minY, b.maxX, b.maxY];
        else
          setCam((c) => {
            if (!c) return c;
            const [x0, y1] = worldToScreen(c, now, b.minX, b.minY);
            const [x1, y0] = worldToScreen(c, now, b.maxX, b.maxY);
            return x0 >= 0 && y0 >= 0 && x1 <= now.width && y1 <= now.height ? c : fitBox(now, b.minX, b.minY, b.maxX, b.maxY, 100);
          });
      },
      finish: () => finish.current(),
    }),
    [home],
  );

  const toolFields: readonly ToolField[] = isDrawTool(tool) ? modeFields(tool, options, picks.length) : [];
  const ways = isDrawTool(tool) ? SHAPE_MODES[tool] : [];

  // Undo while drawing lines takes the last one away; carry on from where the chain now ends.
  useEffect(() => {
    if (tool !== 'line' || picks.length !== 1 || chain.current.picks.length < 2) return;
    const at = chainReach(doc.sketch, chain.current.picks.map((p) => p.p));
    if (at === chain.current.at) return;
    chain.current = { ...chain.current, at };
    setPicks([chain.current.picks[at]!]);
  }, [doc.sketch]); // eslint-disable-line react-hooks/exhaustive-deps

  // A menu opened low in the view moves up to fit.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el || !menu) return;
    el.style.top = `${Math.max(0, Math.min(menu.y, size.height - el.offsetHeight - 4))}px`;
    el.style.left = `${Math.max(0, Math.min(menu.x, size.width - el.offsetWidth - 4))}px`;
  }, [menu, size]);

  const cancelShape = () => {
    setPicks([]);
    setFields({});
  };

  // Keys: Space held = pan with the left button. Esc cancels the current shape, then the tool.
  // Typing a number after the first click goes into the first size box.
  useEffect(() => {
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const down = (e: KeyboardEvent) => {
      if (typing(e)) return;
      if (e.key === 'Escape' && (menu || press.current)) {
        // Close the menu, or drop the drag; what is picked stays picked.
        e.preventDefault();
        setMenu(null);
        press.current = null;
        setDragCmd(null);
        setBox(null);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && isDrawTool(tool) && picks.length > 0 && !(tool === 'line' && chain.current.at > 0)) {
        // Undo part way through a shape takes back the last click, not the shape before it.
        e.preventDefault();
        e.stopImmediatePropagation();
        setPicks(picks.slice(0, -1));
        return;
      }
      if (e.key === 'Tab' && !e.shiftKey && toolFields.length > 0 && e.target === canvasRef.current) {
        e.preventDefault();
        fieldRefs.current[0]?.focus();
        return;
      }
      if (e.code === 'Space') spaceDown.current = true;
      if (e.key === 'Enter' && tool === 'curve') {
        finishCurve(picks);
      } else if (e.key === 'Escape' || (e.key === 'Enter' && tool === 'line')) {
        if (picks.length > 0) cancelShape();
        else if (e.key === 'Escape' && tool !== 'select') onToolDone();
      } else if (tool !== 'select' && toolFields.length > 0 && /^[0-9.]$/.test(e.key) && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setFields((f) => ({ ...f, [toolFields[0]!.key]: e.key }));
        fieldRefs.current[0]?.focus();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceDown.current = false;
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up);
    };
  });

  // Wheel zoom needs a non-passive listener so the page does not scroll.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const factor = Math.pow(1.0015, -e.deltaY);
      setCam((c) => (c ? zoomAt(c, { width: r.width, height: r.height }, e.clientX - r.left, e.clientY - r.top, factor) : c));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const refuse = (key: string, why: string) => setRefused((r) => ({ ...r, [key]: { text: fields[key] ?? '', why } }));

  /** Typed sizes, in mm and degrees; blank or unreadable boxes are left out. `exprs` gets the ones that use a variable. */
  const typedValues = (onUnread?: (why: string, key: string) => void, exprs: FieldExprs = {}, boxes = toolFields): FieldValues => {
    const out: FieldValues = {};
    const lookup = variableLookup(doc.variables);
    for (const f of boxes) {
      const text = fields[f.key]?.trim();
      if (!text) continue;
      const v = readBox(f.kind === 'angle' ? text.replace('°', '') : text, f.kind === 'angle' ? 'number' : 'length', doc.units, lookup);
      if (typeof v !== 'string') {
        out[f.key] = v.value;
        if (v.expr) exprs[f.key] = v.expr;
      } else onUnread?.(`${f.label}: ${v}`, f.key);
    }
    return out;
  };

  /** Where a click at `s` lands, with typed sizes applied. */
  const cursorPick = (s: SnapTarget): ModePick | null => {
    if (!isDrawTool(tool)) return null;
    const typed = typedValues();
    if (picks.length > 0 && Object.keys(typed).length > 0) return modePick(tool, options, picks.map((p) => p.p), s.p, typed);
    return { p: s.p, pointId: s.pointId };
  };

  // Draw.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || !cam || size.width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(size.width * dpr);
    el.height = Math.round(size.height * dpr);
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const dashed = dragCmd ? undefined : patternPreview?.dashed;
    const points = detailed && !props.nodeMode;
    const dragging = dragCmd !== null;
    // The drawing itself is painted once and kept: moving the mouse over a big job only repaints what is on top.
    const under = [cam, size, dpr, shown, props.relief, props.trace, depth, dragging ? null : regions, dragging, selection, pickedIds, camOverlay?.shapeIds, picker?.picked, points, dashed, free];
    drawing.current.show(ctx, under, (on) => {
      drawScene(on, cam, size, shown);
      if (shown.reliefs) drawReliefs(on, cam, size, shown.reliefs, props.relief ?? null);
      if (props.trace) drawTrace(on, cam, size, props.trace);
      if (depth && depth.mode !== 'off') drawDepth(on, cam, size, depth.mode, depth.levels, depth.layers);
      if (!dragging) drawAreas(on, cam, size, regions, (r) => (selection.has(AREA + r.key) ? 'rgba(23,114,116,0.22)' : null));
      // Picked areas show their outline as picked too.
      drawSketch(on, cam, size, shown, new Set([...selection, ...pickedIds, ...(camOverlay?.shapeIds ?? []), ...(picker?.picked ?? [])]), points, dashed, free);
    });
    const hoverKey = tool === 'select' && !dragging && !picker && !hover?.curveId ? hover?.areaKey : undefined;
    if (hoverKey !== undefined && !selection.has(AREA + hoverKey)) drawAreas(ctx, cam, size, regions, (r) => (r.key === hoverKey ? 'rgba(23,114,116,0.08)' : null));
    const lit = (id: string) => selection.has(id) || pickedSet.has(id) || !!camOverlay?.shapeIds?.includes(id) || !!picker?.picked.includes(id);
    // The area under the cursor shows its outline as hovered.
    const hoverIds = new Set<string>();
    // Areas that crossing lines bound are outlined themselves, not by their whole lines.
    const outlines: { polygon: readonly Vec[]; picked: boolean }[] = (camOverlay?.outlines ?? []).map((polygon) => ({ polygon, picked: true }));
    const hoverArea = (r: { key: string; polygon: readonly Vec[]; curveIds: readonly string[] } | undefined) => {
      if (r && isSplit(r.key)) outlines.push({ polygon: r.polygon, picked: false });
      else for (const id of r?.curveIds ?? []) for (const w of whole(id)) hoverIds.add(w);
    };
    // Picking a stock shape: the shape under the cursor shows as hovered.
    if (shapeAt && hover) hoverArea(shapeAt(hover.world, (PICK_PX * 1.5) / cam.scale));
    // Picking a side: its line shows as hovered.
    const line = camPick?.kind === 'line' && hover ? camPick.lineAt(hover.world) : null;
    if (line) hoverIds.add(line);
    if (tool === 'select' && !dragCmd && !picker) {
      if (hover?.curveId) for (const id of whole(hover.curveId)) hoverIds.add(id);
      else if (hover?.areaKey) hoverArea(regions.find((r) => r.key === hover.areaKey)?.outer);
    }
    if (!dragCmd) for (const r of regions) if (isSplit(r.key) && selection.has(AREA + r.key)) outlines.push({ polygon: r.outer.polygon, picked: true });
    if (picker?.hot) hoverIds.add(picker.hot);
    drawHovered(ctx, cam, size, shown, [...hoverIds].filter((id) => !lit(id) && !dashed?.has(id)));
    for (const o of outlines) drawOutline(ctx, cam, size, o.polygon, o.picked);
    if (dashed) drawGhost(ctx, cam, size, visibleCurves(shown).filter((c) => dashed.has(c.id)), false);
    if (trimTarget) drawTrim(ctx, cam, size, trimTarget.piece);
    if (camOverlay) {
      const pr = press.current;
      const now = pr?.kind === 'board' && pr.moved ? boardMoved(camOverlay, pr.label.board!, pr.by) : camOverlay;
      overlay.current.show(ctx, [cam, size, dpr, now], (on) => drawCamOverlay(on, cam, size, now));
    }
    drawOrigin(ctx, cam, size);
    if (props.nodeMode) nodes.draw(ctx);
    else if (tool === 'select') drawOpenEnds(ctx, cam, size, gaps);
    if (isDrawTool(tool) && hover) {
      const cursor = cursorPick(hover.snapped ?? { kind: 'grid', p: hover.world }) ?? { p: hover.snapped?.p ?? hover.world };
      if (picks.length > 0) {
        drawPreview(ctx, cam, size, modePreview(tool, options, picks, cursor));
        const text = modeReadout(tool, options, picks, cursor, doc.units);
        if (text) drawLabel(ctx, worldToScreen(cam, size, cursor.p[0], cursor.p[1]), text);
      }
      if (hover.snapped && hover.snapped.kind !== 'grid') drawSnap(ctx, worldToScreen(cam, size, hover.snapped.p[0], hover.snapped.p[1]), hover.snapped.kind);
    }
    if (showHandles) {
      const b = shownBox;
      if (b) drawHandles(ctx, handleSpots(b).map((x) => x.s));
      if (b) drawDragBase(ctx, worldToScreen(cam, size, ...dragBase(b)));
      const pr = press.current;
      if (b && hover && pr && (pr.kind === 'resize' || pr.kind === 'radius') && pr.moved) {
        const text =
          pr.kind === 'radius'
            ? `⌀ ${formatLength(b.maxX - b.minX, doc.units)}`
            : `${formatLength(b.maxX - b.minX, doc.units)} × ${formatLength(b.maxY - b.minY, doc.units)}`;
        drawLabel(ctx, hover.screen, text);
      }
    }
    if (tool === 'select' && hover?.snapped && hover.snapped.kind !== 'grid') {
      drawSnap(ctx, worldToScreen(cam, size, hover.snapped.p[0], hover.snapped.p[1]), hover.snapped.kind);
    }
    if (fresh.length > 0) drawGhost(ctx, cam, size, fresh, props.ghostSolid === true);
    if (box) drawBox(ctx, cam, size, box.from, box.to);
    if (camPick?.kind === 'brush' && hover) {
      const pr = press.current;
      drawBrush(ctx, (pr?.kind === 'brush' ? pr.points : [hover.world]).map((p) => worldToScreen(cam, size, p[0], p[1])), hover.screen, camPick.radius * cam.scale, pr?.kind === 'brush');
    }
    if (box && camPick?.kind === 'rect' && hover) {
      drawLabel(ctx, hover.screen, `${formatLength(Math.abs(box.to[0] - box.from[0]), doc.units)} × ${formatLength(Math.abs(box.to[1] - box.from[1]), doc.units)}`);
    }
  });

  const toWorld = (e: React.PointerEvent<HTMLCanvasElement>): { world: Vec; screen: Vec } => {
    const r = e.currentTarget.getBoundingClientRect();
    const screen: Vec = [e.clientX - r.left, e.clientY - r.top];
    // Its size right now: just after the view is shown again, `size` is still the hidden one.
    const now = { width: e.currentTarget.clientWidth, height: e.currentTarget.clientHeight };
    return { screen, world: cam ? screenToWorld(cam, now, screen[0], screen[1]) : [0, 0] };
  };

  const snapAt = (world: Vec, among: readonly SnapTarget[] = targets): SnapTarget => {
    if (!cam) return { kind: 'grid', p: world };
    return snap(among, world, SNAP_PX / cam.scale, snapToGrid ? chooseGrid(cam.scale, doc.units).minor : null);
  };

  const nodes = useNodeEdit({ doc, shown, cam, size, pickable, picked: pickedIds, mode: props.nodeMode ?? null, targets, snapAt, onError, onPick: onSelect, onDrag: setDragCmd, onBox: setBox });

  /** A click while drawing. `from` is the clicks so far (the state, unless a typed size placed the first one too). */
  const click = (pick: ModePick, from: readonly Pick[] = picks) => {
    if (!isDrawTool(tool)) return;
    const next = [...from, pick];
    if (next.length === 1) chain.current = { picks: next, at: 0 };
    if (tool === 'curve') {
      // A click back on the first point closes the curve and finishes it.
      if (next.length > 3 && dist(next[0]!.p, pick.p) === 0) finishCurve(next);
      else setPicks(next);
      return;
    }
    if (next.length < modeClicks(tool, options)) {
      setPicks(next);
      return;
    }
    const cmd = modeCommand(tool, options, next);
    if (typeof cmd === 'string') {
      onError(cmd);
      return;
    }
    const exprs: FieldExprs = {};
    // Every box typed in, also those that went with an earlier click.
    const typed = typedValues(undefined, exprs, next.slice(1).flatMap((_, i) => modeFields(tool, options, i + 1)));
    const err = dispatch(props.keepSizes && cam ? { ...cmd, sizes: modeSizes(tool, options, next.map((p) => p.p), typed, exprs, SIZE_GAP / cam.scale) } : cmd);
    setFields({});
    if (err) {
      onError(err);
      setPicks([]);
      return;
    }
    if (tool === 'line') {
      // Keep drawing from the end just placed, until the chain closes on its own start.
      const { picks: before, at } = chain.current;
      chain.current = { picks: [...before.slice(0, at + 1), pick], at: at + 1 };
      setPicks(before[0] && dist(before[0].p, pick.p) < 1e-9 ? [] : [pick]);
    } else setPicks([]);
  };

  /** Add the curve through these clicks. */
  const finishCurve = (ps: readonly Pick[]) => {
    setPicks([]);
    if (ps.length < 2) return;
    const cmd = buildCommand('curve', ps, options);
    if (typeof cmd === 'string') return onError(cmd);
    const err = dispatch(cmd);
    if (err) onError(err);
  };

  /**
   * Enter in a size box: finish the shape with the typed sizes. With nothing
   * clicked yet, the shape starts at the origin and goes right and up.
   * Returns whether that made the shape.
   */
  const commitTyped = (): boolean => {
    if (!isDrawTool(tool)) return false;
    const first: Pick = picks[0] ?? { p: [0, 0], pointId: pointAt(doc.sketch, [0, 0]) };
    const p0 = first.p;
    const cursor = picks.length === 0 ? p0 : (hover?.snapped?.p ?? hover?.world ?? [p0[0] + 1, p0[1]]);
    // A box that can't be read stops here, rather than drawing at some other size.
    let unread: string | null = null;
    const typed = typedValues((why, key) => {
      unread ??= why;
      refuse(key, why);
    });
    if (unread) {
      onError(unread);
      return false;
    }
    const from = picks.length === 0 ? [first] : picks;
    const pick = modePick(tool, options, from.map((p) => p.p), cursor, typed);
    if (!pick) {
      const why = 'Size must be more than zero';
      for (const f of toolFields) if (f.kind !== 'angle' && !((typed[f.key] ?? 1) > 0)) refuse(f.key, why);
      onError(why);
      return false;
    }
    if (picks.length === 0) chain.current = { picks: [first], at: 0 };
    click(pick, from);
    canvasRef.current?.focus();
    return from.length + 1 >= modeClicks(tool, options);
  };

  finish.current = () => {
    if (!isDrawTool(tool)) return true;
    if (tool === 'curve') {
      finishCurve(picks);
      return true;
    }
    if (!toolFields.some((f) => fields[f.key]?.trim())) return true;
    // On the way to another tool the cursor no longer says how big it is: every length has to be typed.
    const blank = toolFields.findIndex((f) => f.kind === 'length' && !fields[f.key]?.trim());
    const at = blank >= 0 ? blank : toolFields.findIndex((f) => typeof typedValues(undefined, {}, [f])[f.key] !== 'number' && fields[f.key]?.trim());
    if (blank >= 0) {
      const { key, label } = toolFields[blank]!;
      const why = `${label}: enter a size`;
      setFields((v) => ({ ...v, [key]: '' }));
      setRefused((r) => ({ ...r, [key]: { text: '', why } }));
      onError(why);
    } else if (commitTyped()) return true;
    fieldRefs.current[Math.max(0, at)]?.focus();
    return false;
  };

  /** Points of a set of curves, so a drag doesn't snap onto what it is moving. */
  const movingPoints = (ids: Iterable<string>): Set<string> => {
    const out = new Set<string>();
    for (const id of ids) {
      const c = doc.sketch.curves[id];
      if (!c) continue;
      for (const id of curvePointIds(c)) out.add(id);
    }
    return out;
  };

  /** Is this the centre of a picked circle or arc? */
  const pickedCenter = (pointId: string): boolean =>
    selectedCurveIds().some((id) => {
      const c = doc.sketch.curves[id];
      return (c?.kind === 'circle' || c?.kind === 'arc') && c.center === pointId;
    });


  const startMove = (screen: Vec, world: Vec, ids: string[]): Press => {
    const b = boundsOf(ids.flatMap((id) => (doc.sketch.curves[id] ? [resolveCurve(doc.sketch, doc.sketch.curves[id]!)] : [])));
    // It lands on everything that stays where it is.
    const moving = movingPoints(ids);
    for (const p of lettingGo(doc, ids).keys()) moving.delete(p);
    const picked = new Set(ids);
    const curves = Object.fromEntries(Object.entries(doc.sketch.curves).filter(([id, c]) => !picked.has(id) && !curvePointIds(c).some((p) => moving.has(p))));
    return { kind: 'move', screen, world, base: b ? dragBase(b) : world, ids, snaps: snapTargets({ ...doc, sketch: { ...doc.sketch, curves } }), moved: false };
  };

  const overLabel = (screen: Vec): BoardLabel | null =>
    cam && tool === 'select' && !offsetMode && props.boardLabels && camOverlay?.labels ? labelAt(cam, size, camOverlay.labels, screen) : null;

  /** The visible 3D model at a point: the last one brought in when they overlap. */
  const reliefAt = (p: Vec) => (doc.reliefs ?? []).filter((r) => r.visible && onRelief(r, p[0], p[1])).pop() ?? null;

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const panButton = e.button === 1 || e.button === 2 || (e.button === 0 && spaceDown.current);
    e.currentTarget.focus();
    setMenu(null);
    if (panButton) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, y: e.clientY, button: e.button, startX: e.clientX, startY: e.clientY };
      return;
    }
    if (e.button !== 0 || !cam) return;
    const { world, screen } = toWorld(e);
    if (camPick?.kind === 'point') {
      camPick.onPoint(snapAt(world, [...targets, ...camPick.snaps]));
      return;
    }
    if (camPick?.kind === 'shape') {
      camPick.onShape(world, (PICK_PX * 1.5) / cam.scale);
      return;
    }
    if (camPick?.kind === 'brush') {
      e.currentTarget.setPointerCapture(e.pointerId);
      press.current = { kind: 'brush', screen, points: [world], moved: false };
      setHover({ world, screen, snapped: null, curveId: null, areaKey: null });
      return;
    }
    if (camPick?.kind === 'line') {
      const id = camPick.lineAt(world);
      if (id) camPick.onLine(id);
      return;
    }
    if (camPick?.kind === 'rect') {
      e.currentTarget.setPointerCapture(e.pointerId);
      press.current = { kind: 'camRect', screen, world: snapAt(world).p };
      return;
    }
    if (props.onPickPoint) {
      props.onPickPoint(world);
      return;
    }
    if (props.nodeMode) {
      e.currentTarget.setPointerCapture(e.pointerId);
      nodes.down(world, screen, e.shiftKey);
      return;
    }
    if (tool === 'trim') {
      const hit = curveAt(trimmable, world, PICK_PX / cam.scale);
      const err = hit && dispatch({ type: 'trimCurve', id: hit.id, x: world[0], y: world[1] });
      if (err) onError(err);
      return;
    }
    if (picker) {
      e.currentTarget.setPointerCapture(e.pointerId);
      press.current = { kind: 'box', screen, world };
      return;
    }
    if (tool !== 'select') {
      const s = snapAt(world);
      click(cursorPick(s) ?? { p: s.p, pointId: s.pointId });
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    const label = overLabel(screen);
    if (label) {
      press.current = { kind: 'board', screen, world, label, by: [0, 0], moved: false };
      return;
    }
    const tol = PICK_PX / cam.scale;
    const grab = grabs.reduce<SnapTarget | null>((best, g) => (dist(g.p, world) <= tol && (!best || dist(g.p, world) < dist(best.p, world)) ? g : best), null);
    const hit = curveAt(pickable, world, tol);
    const b = showHandles ? docBox : null;
    const handle = b ? handleSpots(b).find((x) => dist(x.s, screen) <= PICK_PX + 1) : undefined;
    if (offsetMode && !e.shiftKey) {
      press.current = { kind: 'offset', screen, world, moved: false };
    } else if (b && handle && !e.shiftKey && !e.altKey) {
      const ids = selectedCurveIds();
      const even = ids.some((id) => {
        const k = doc.sketch.curves[id]?.kind;
        return k === 'circle' || k === 'arc' || textAt.has(id);
      });
      // The handle sits a little outside the box: drag the box edge, not the handle, onto snaps.
      const grab = sub(world, handleAt(b, handle.h));
      press.current = { kind: 'resize', screen, world, ids, box: b, handle: handle.h, even, grab, moved: false };
    } else if (grab?.pointId && !e.shiftKey && !e.altKey && pickedCenter(grab.pointId)) {
      // The centre of a picked circle moves what is picked, not the other circles on that centre.
      press.current = startMove(screen, world, selectedCurveIds());
    } else if (grab?.pointId && !e.shiftKey && !e.altKey) {
      press.current = { kind: 'point', screen, world, pointId: grab.pointId, moved: false };
    } else if (hit && hit.kind === 'circle' && !e.shiftKey && !e.altKey && selectedCurveIds().every((id) => id === hit.id)) {
      // Dragging the edge of a lone circle sizes it; its centre point moves it.
      press.current = { kind: 'radius', screen, world, id: hit.id, center: hit.center, r: hit.r, moved: false };
      onSelect(new Set([hit.id]));
    } else if (hit && !e.shiftKey && !e.altKey) {
      const ids = selection.has(hit.id) ? selectedCurveIds() : [...whole(hit.id)];
      press.current = startMove(screen, world, ids);
    } else {
      const r = !e.shiftKey && !e.altKey && !offsetMode && !props.picking ? reliefAt(world) : null;
      if (r && r.id === props.relief) press.current = { kind: 'relief', screen, world, grab: snapAt(world).p, id: r.id, from: [r.x, r.y], moved: false };
      else press.current = { kind: 'box', screen, world };
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (d) {
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      drag.current = { ...d, x: e.clientX, y: e.clientY };
      setCam((c) => (c ? pan(c, dx, dy) : c));
      return;
    }
    if (!cam) return;
    const { world, screen } = toWorld(e);
    if (props.nodeMode && !camPick) {
      const snapped = nodes.move(world, screen, e.altKey);
      const curveId = snapped || nodes.busy() ? null : (curveAt(pickable, world, PICK_PX / cam.scale)?.id ?? null);
      setHover({ world, screen, snapped, curveId, areaKey: null });
      return;
    }
    const pr = press.current;
    if (pr?.kind === 'camRect') {
      const s = snapAt(world);
      setBox({ from: pr.world, to: s.p });
      setHover({ world, screen, snapped: s, curveId: null, areaKey: null });
      return;
    }
    if (camPick?.kind === 'brush') {
      if (pr?.kind === 'brush' && dist(pr.points[pr.points.length - 1]!, world) * cam.scale >= 2) pr.points.push(world);
      setHover({ world, screen, snapped: null, curveId: null, areaKey: null });
      return;
    }
    if (camPick) {
      setHover({ world, screen, snapped: snapAt(world, camPick.kind === 'point' ? [...targets, ...camPick.snaps] : targets), curveId: null, areaKey: null });
      return;
    }
    if (pr?.kind === 'board') {
      const id = pr.label.board;
      if (!id || !(pr.moved || dist(pr.screen, screen) > DRAG_PX)) return;
      pr.moved = true;
      // The board's corner lands on snaps: other boards' corners aren't sketch points, the grid is.
      const corner = pr.label.at;
      const s = snapAt([corner[0] + world[0] - pr.world[0], corner[1] + world[1] - pr.world[1]], []);
      pr.by = sub(s.p, corner);
      const cmd = props.boardLabels?.move(id, pr.by[0], pr.by[1], false);
      if (cmd && typeof cmd !== 'string') setDragCmd(cmd);
      setHover({ world, screen, snapped: null, curveId: null, areaKey: null });
      return;
    }
    if (pr) {
      const far = pr.kind === 'box' ? dist(pr.screen, screen) > DRAG_PX : pr.kind !== 'offset' ? pr.moved || dist(pr.screen, screen) > DRAG_PX : false;
      if (pr.kind === 'resize' && far) {
        pr.moved = true;
        const skip = movingPoints(pr.ids);
        const s = snapAt(sub(world, pr.grab), targets.filter((t) => !(t.pointId && skip.has(t.pointId)) && t.kind !== 'mid' && t.kind !== 'quad'));
        setDragCmd({ type: 'transformCurves', ids: pr.ids, m: handleDrag(pr.box, pr.handle, s.p, pr.even) });
        setHover({ world, screen, snapped: s, curveId: null, areaKey: null });
        return;
      }
      if (pr.kind === 'radius' && far) {
        pr.moved = true;
        const s = snapAt(world, targets.filter((t) => t.kind !== 'quad' && !(t.kind === 'center' && dist(t.p, pr.center) < 1e-9)));
        const r = dist(s.p, pr.center);
        if (r > 1e-3) setDragCmd({ type: 'transformCurves', ids: [pr.id], m: scaleAbout(pr.center, r / pr.r) });
        setHover({ world, screen, snapped: s, curveId: null, areaKey: null });
        return;
      }
      if (pr.kind === 'relief' && far) {
        pr.moved = true;
        const s = snapAt(world);
        const [dx, dy] = sub(s.p, pr.grab);
        setDragCmd({ type: 'updateRelief', id: pr.id, patch: { x: pr.from[0] + dx, y: pr.from[1] + dy } });
        setHover({ world, screen, snapped: s, curveId: null, areaKey: null });
        return;
      }
      if (pr.kind === 'box' && far) setBox({ from: pr.world, to: world });
      if (pr.kind === 'offset' && (pr.moved || dist(pr.screen, screen) > DRAG_PX)) {
        pr.moved = true;
        const s = snapAt(world);
        onOffsetDrag?.(s.p);
        setHover({ world, screen, snapped: s, curveId: null, areaKey: null });
        return;
      }
      if (pr.kind === 'point' && far) {
        pr.moved = true;
        const s = snapAt(world, targets.filter((t) => t.pointId !== pr.pointId && !(t.kind === 'mid' || t.kind === 'quad')));
        setDragCmd({ type: 'movePoints', moves: [{ id: pr.pointId, x: s.p[0], y: s.p[1] }] });
        setHover({ world, screen, snapped: s, curveId: null, areaKey: null });
        return;
      }
      if (pr.kind === 'move' && far) {
        pr.moved = true;
        const s = snapAt(add(pr.base, sub(world, pr.world)), pr.snaps);
        const [dx, dy] = sub(s.p, pr.base);
        setDragCmd({ type: 'transformCurves', ids: pr.ids, m: translate(dx, dy) });
        setHover({ world, screen, snapped: s, curveId: null, areaKey: null });
        return;
      }
    }
    if (picker) {
      if (!pr) picker.onMove(world, PICK_PX / cam.scale);
      setHover({ world, screen, snapped: null, curveId: null, areaKey: null });
      return;
    }
    const curveId = tool === 'select' && !pr && !overLabel(screen) ? curveAt(pickable, world, PICK_PX / cam.scale)?.id ?? null : null;
    setHover({
      world,
      screen,
      snapped: isDrawTool(tool) ? snapAt(world) : null,
      curveId,
      areaKey: tool === 'select' && !pr && !curveId && !overLabel(screen) ? regionAt(pickableRegions, world)?.key ?? null : null,
    });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pd = drag.current;
    if (pd) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      drag.current = null;
      // A right click that didn't pan: the shape menu.
      if (pd.button === 2 && Math.hypot(e.clientX - pd.startX, e.clientY - pd.startY) <= DRAG_PX && tool === 'select' && cam && !props.nodeMode && !picker) {
        const { world, screen } = toWorld(e);
        const line = curveAt(pickable, world, PICK_PX / cam.scale)?.id;
        const area = line ? null : regionAt(pickableRegions, world);
        const hit = line ?? area?.outer.curveIds[0] ?? null;
        if (hit || selection.size > 0) setMenu({ x: screen[0], y: screen[1], curveId: hit, area: area?.key ?? null });
      }
      return;
    }
    if (props.nodeMode && !camPick) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      nodes.up(e.shiftKey);
      return;
    }
    const pr = press.current;
    press.current = null;
    if (!pr || !cam) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    if (pr.kind === 'camRect') {
      const b = box;
      setBox(null);
      if (b && camPick?.kind === 'rect' && Math.abs(b.to[0] - b.from[0]) > 1e-6 && Math.abs(b.to[1] - b.from[1]) > 1e-6) camPick.onRect(b.from, b.to);
      return;
    }

    if (pr.kind === 'brush') {
      if (camPick?.kind === 'brush') camPick.onStroke(pr.points);
      return;
    }

    if (pr.kind === 'board') {
      setDragCmd(null);
      if (!pr.moved) return props.boardLabels?.onOpen(pr.label);
      if (dist(pr.by, [0, 0]) < 1e-9) return;
      const cmd = props.boardLabels?.move(pr.label.board!, pr.by[0], pr.by[1], true);
      const err = !cmd ? null : typeof cmd === 'string' ? cmd : dispatch(cmd);
      if (err) onError(err);
      return;
    }

    // A finished drag: send the one command for the whole drag.
    if (pr.kind === 'offset' && pr.moved) return;
    if (pr.kind !== 'box' && pr.kind !== 'offset' && pr.moved) {
      const cmd = dragCmd;
      setDragCmd(null);
      if (cmd) {
        const err = dispatch(cmd);
        if (err) onError(err);
        else if (pr.kind === 'move') onSelect(new Set(pr.ids));
      }
      return;
    }
    // A handle or circle edge pressed without moving keeps the selection as it is.
    if (pr.kind === 'resize' || pr.kind === 'radius') return;

    const { world } = toWorld(e);
    if (picker) {
      if (box) picker.onBox(box.from, box.to);
      else picker.onClick(world, PICK_PX / cam.scale);
      setBox(null);
      return;
    }
    // Alt-click: the shape and everything inside it.
    if (e.altKey && !box) {
      const hit = curveAt(pickable, world, PICK_PX / cam.scale)?.id ?? regionAt(pickableRegions, world)?.outer.curveIds[0];
      if (hit) selectWith(insideOf(hit), e.shiftKey);
      return;
    }
    let ids: string[];
    if (box) {
      const inside = box.to[0] >= box.from[0];
      const caught = new Set(curvesInBox(pickable, box.from, box.to, inside, 0.5 / cam.scale));
      ids = [...new Set([...caught].flatMap((id) => (!inside || whole(id).every((w) => caught.has(w)) ? whole(id) : [])))];
      setBox(null);
    } else {
      const hit = curveAt(pickable, world, PICK_PX / cam.scale);
      const area = hit ? null : regionAt(pickableRegions, world);
      const text = textAt.get(hit?.id ?? area?.outer.curveIds[0] ?? '');
      ids = text ? [...text.curves] : hit ? [hit.id] : area ? [AREA + area.key] : [];
      // A click on nothing drawn picks the 3D model there, or none.
      if (!e.shiftKey && !offsetMode && !props.picking) props.onRelief?.(hit || area ? null : reliefAt(world)?.id ?? null);
    }
    if (e.shiftKey) {
      const next = new Set(selection);
      // Shift-click toggles one curve, area or text; a Shift box adds.
      if (!box && ids.every((id) => next.has(id))) for (const id of ids) next.delete(id);
      else for (const id of ids) next.add(id);
      onSelect(next);
    } else onSelect(new Set(ids));
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    // Double-click ends a chain of lines, or finishes a curve (the double-click added the last point twice).
    if (tool === 'line') cancelShape();
    if (tool === 'curve') finishCurve(picks);
    if (tool !== 'select' || picker || !cam) return;
    // Double-click a line: every line joined to it (the chain).
    const r = e.currentTarget.getBoundingClientRect();
    const world = screenToWorld(cam, size, e.clientX - r.left, e.clientY - r.top);
    if (props.nodeMode) return nodes.doubleClick(world);
    const hit = curveAt(pickable, world, PICK_PX / cam.scale);
    const text = textAt.get(hit?.id ?? regionAt(pickableRegions, world)?.outer.curveIds[0] ?? '');
    if (text && !e.shiftKey && !props.picking && !camPick && !offsetMode) return props.onEditText?.(text.id);
    if (!hit) return;
    selectWith(chainOf(hit.id), e.shiftKey);
  };

  const pickableIds = () => new Set(pickable.map((c) => c.id));
  const chainOf = (curveId: string) => connectedChain(doc, curveId).flatMap(whole).filter((id) => pickableIds().has(id));
  const insideOf = (curveId: string) => shapeAndInside(doc, findLoops(doc), curveId).flatMap(whole).filter((id) => pickableIds().has(id));
  const selectWith = (ids: string[], add: boolean) => onSelect(add ? new Set([...selection, ...ids]) : new Set(ids));

  const menuItems: { label: string; key?: string; run(): void }[] = [];
  const menuText = menu?.curveId ? textAt.get(menu.curveId) : undefined;
  if (menuText) {
    menuItems.push(
      { label: 'Edit text', key: 'Double-click', run: () => props.onEditText?.(menuText.id) },
      {
        label: 'Convert to shapes',
        run: () => {
          const err = dispatch({ type: 'textToShapes', ids: [menuText.id] });
          if (err) onError(err);
        },
      },
    );
  } else if (menu?.curveId) {
    const id = menu.curveId;
    menuItems.push(
      { label: 'Select chain', key: 'Double-click', run: () => selectWith(chainOf(id), false) },
      { label: 'Select inside', key: 'Alt+click', run: () => selectWith(insideOf(id), false) },
    );
  }
  if (menu) {
    const mine = menu.curveId ? patternWith(doc, menu.curveId) : undefined;
    // Menu actions work on what is picked, or on the shape under the cursor if nothing is.
    const target = () => {
      if (menu.curveId && !selection.has(menu.curveId) && ![...selection].some((s) => s.startsWith(AREA))) onSelect(new Set(whole(menu.curveId)));
    };
    const chain = menu.curveId ? chainOf(menu.curveId) : [];
    const ends = openEnds(doc, chain).length;
    if (onNodes) menuItems.push({ label: 'Edit nodes', key: 'N', run: () => (target(), onNodes()) });
    if (ends > 0 && onCloseShapes) {
      menuItems.push({
        label: ends === 2 && chain.length > 1 ? 'Close with line' : 'Close shapes…',
        run: () => {
          if (ends !== 2 || chain.length < 2) return onCloseShapes();
          const err = dispatch({ type: 'closeChain', ids: chain });
          if (err) onError(err);
        },
      });
    }
    menuItems.push(
      { label: 'Offset…', key: 'O', run: () => (target(), onOffset?.()) },
      ...(onPattern ? [{ label: 'Pattern…', run: () => (target(), onPattern(null)) }] : []),
      ...(mine ? [{ label: `Edit ${mine.name}…`, run: () => onPattern?.(mine.id) }] : []),
      { label: 'Extrude…', run: () => (target(), onBuild?.('extrude')) },
      { label: 'Cut…', run: () => (target(), onBuild?.('cut')) },
      { label: 'Carve…', run: () => (target(), onBuild?.('carve')) },
      ...(toolpathItems ?? []).map((item) => ({
        label: item.label,
        run: () => {
          // What is picked if it was clicked, else the shape or area under the cursor.
          const under = new Set(menu.area ? [AREA + menu.area] : [menu.curveId!]);
          const hit = menu.area ? selection.has(AREA + menu.area) || selection.has(menu.curveId!) : !menu.curveId || selection.has(menu.curveId);
          const picked = hit ? selection : under;
          onSelect(picked);
          item.run(picked);
        },
      })),
      {
        label: 'Delete',
        key: 'Del',
        run: () => {
          const ids = selection.size > 0 ? selectedCurveIds() : menu.curveId ? [...whole(menu.curveId)] : [];
          if (ids.length === 0) return;
          const err = dispatch({ type: 'deleteCurves', ids });
          if (err) onError(err);
          else onSelect(new Set());
        },
      },
    );
  }

  const overHandle = (() => {
    if (!showHandles || !hover || dragCmd) return null;
    const b = docBox;
    return b ? handleSpots(b).find((x) => dist(x.s, hover.screen) <= PICK_PX + 1)?.h ?? null : null;
  })();
  const handleCursor = (h: Handle) => (h.hx === 0 ? 'ns-resize' : h.hy === 0 ? 'ew-resize' : h.hx === h.hy ? 'nesw-resize' : 'nwse-resize');
  const cursor = props.onPickPoint || camPick || (picker && !picker.hot)
    ? 'crosshair'
    : picker
      ? 'pointer'
      : tool === 'select'
      ? dragCmd
        ? 'grabbing'
        : hover && overLabel(hover.screen)
          ? 'move'
        : overHandle
          ? handleCursor(overHandle)
          : hover?.curveId || hover?.areaKey
            ? 'pointer'
            : 'default'
      : tool === 'trim' && trimTarget
        ? 'pointer'
        : 'crosshair';
  const hints = isDrawTool(tool) && picks.length > 0 && hover ? modeValues(tool, options, picks.map((p) => p.p), hover.snapped?.p ?? hover.world) : {};
  const hint = (f: ToolField): string => {
    const v = hints[f.key];
    if (v === undefined) return '';
    return f.kind === 'angle' ? `${v.toFixed(1)}°` : formatLength(v, doc.units, false);
  };

  return (
    <>
      <canvas
        ref={canvasRef}
        tabIndex={0}
        data-testid="view-2d"
        aria-label="2D sketch view"
        style={{ display: 'block', width: '100%', height: '100%', background: theme.canvas, touchAction: 'none', cursor, outline: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => {
          if (press.current) return;
          setHover(null);
          picker?.onMove(null, 0);
        }}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
      />
      {cam && props.overlay?.(shown, cam, size)}
      {menu && menuItems.length > 0 && (
        <div ref={menuRef} className="menu ctx-menu" role="menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()}>
          {menuItems.map((m) => (
            <button
              key={m.label}
              className="menu-item"
              role="menuitem"
              onClick={() => {
                setMenu(null);
                m.run();
              }}
            >
              <span className="check" />
              <span className="label">{m.label}</span>
              {m.key && <span className="shortcut">{m.key}</span>}
            </button>
          ))}
        </div>
      )}
      {isDrawTool(tool) && (toolFields.length > 0 || ways.length > 0) && (
        <div className="tool-opts" role="group" aria-label="Sizes">
          {ways.length > 0 && (
            <ShapeWays
              tool={tool}
              value={modeOf(tool, options)!}
              onChange={(mode) => {
                cancelShape();
                onOptions({ ...options, modes: { ...options.modes, [tool]: mode } });
                canvasRef.current?.focus();
              }}
            />
          )}
          {tool === 'poly' && (
            <label>
              Sides
              <NumField label="Sides" value={String(options.sides)} kind="number" accept={wholeNumber(3, 64)} onValue={(sides) => onOptions({ ...options, sides })} />
            </label>
          )}
          {toolFields.map((f, i) => (
            <label key={f.key}>
              {f.label}
              <input
                ref={(el) => {
                  fieldRefs.current[i] = el;
                }}
                className="fld num"
                aria-label={f.label}
                placeholder={hint(f)}
                {...redBox(refused[f.key]?.text === fields[f.key] ? refused[f.key]?.why : null)}
                value={fields[f.key] ?? ''}
                // A click on the drawing would pass over a box that can't be read.
                onBlur={() => typedValues((why, key) => key === f.key && refuse(key, why))}
                onChange={(e) => setFields((v) => ({ ...v, [f.key]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitTyped();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelShape();
                    canvasRef.current?.focus();
                  } else if (e.key === 'Tab' && toolFields.length > 1) {
                    // Tab goes round the size boxes, not off to the buttons.
                    e.preventDefault();
                    const next = fieldRefs.current[(i + (e.shiftKey ? toolFields.length - 1 : 1)) % toolFields.length];
                    next?.focus();
                    next?.select();
                  }
                }}
              />
            </label>
          ))}
        </div>
      )}
    </>
  );
}

/** The drawing on its own, all of it, with each shape's id beside it: a PNG as a data URL. */
export function pictureOfSketch(doc: BilldDocument, size: Size, names: readonly { readonly id: string; readonly at: Vec }[]): string {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d')!;
  const b = sketchBounds(doc);
  const cam = b ? fitBox(size, b.minX, b.minY, b.maxX, b.maxY, 60) : homeCamera(size, doc.units);
  drawScene(ctx, cam, size, doc);
  drawSketch(ctx, cam, size, doc, new Set(), false);
  drawOrigin(ctx, cam, size);
  for (const n of names) {
    const [x, y] = worldToScreen(cam, size, n.at[0], n.at[1]);
    // Above the shape, so it doesn't hide a small one.
    drawLabel(ctx, [x - 10, y - 34], n.id);
  }
  return canvas.toDataURL('image/png');
}

/** How far the origin's marker stays off the edges of the view when the origin itself is outside it, px. */
const ORIGIN_EDGE = 10;

/** The origin, over everything drawn. Out of view, an arrow at the edge points to it, small enough to clear the buttons there. */
function drawOrigin(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size) {
  const [ox, oy] = worldToScreen(cam, size, 0, 0);
  const stroke = (color: string, to: Vec) => {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(...to);
    ctx.stroke();
  };
  ctx.save();
  ctx.lineWidth = 2;
  // X red, Y green, as in the approved screens.
  stroke(theme.axisX, [ox + 40, oy]);
  stroke(theme.axisY, [ox, oy - 40]);
  ctx.fillStyle = theme.canvas;
  ctx.strokeStyle = theme.text;
  ctx.lineWidth = 1.5;
  if (ox >= 0 && oy >= 0 && ox <= size.width && oy <= size.height) {
    ctx.beginPath();
    ctx.arc(ox, oy, 3.5, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  } else {
    const inside = (v: number, max: number) => Math.max(ORIGIN_EDGE, Math.min(max - ORIGIN_EDGE, v));
    const [x, y] = [inside(ox, size.width), inside(oy, size.height)];
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(oy - y, ox - x));
    ctx.beginPath();
    ctx.moveTo(9, 0);
    ctx.lineTo(-6, -7);
    ctx.lineTo(-6, 7);
    ctx.closePath();
    ctx.fillStyle = theme.accent;
    ctx.strokeStyle = theme.canvas;
    ctx.stroke();
    ctx.fill();
  }
  ctx.restore();
}

function drawScene(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, doc: BilldDocument) {
  const { width, height } = size;
  ctx.fillStyle = theme.canvas;
  ctx.fillRect(0, 0, width, height);

  const [x0, y1] = screenToWorld(cam, size, 0, 0);
  const [x1, y0] = screenToWorld(cam, size, width, height);
  const grid = chooseGrid(cam.scale, doc.units);

  const lines = (step: number, color: string) => {
    ctx.beginPath();
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
      const sx = Math.round(worldToScreen(cam, size, x, 0)[0]) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, height);
    }
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
      const sy = Math.round(worldToScreen(cam, size, 0, y)[1]) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(width, sy);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
  };
  lines(grid.minor, theme.gridMinor);
  lines(grid.major, theme.gridMajor);

  // Major grid labels along the bottom and left edges.
  ctx.fillStyle = theme.textMuted;
  ctx.font = `11px ${theme.font}`;
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'center';
  for (let x = Math.ceil(x0 / grid.major) * grid.major; x <= x1; x += grid.major) {
    const sx = worldToScreen(cam, size, x, 0)[0];
    if (sx > 30 && sx < width - 20) ctx.fillText(formatLength(x, doc.units, false), sx, height - 4);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let y = Math.ceil(y0 / grid.major) * grid.major; y <= y1; y += grid.major) {
    const sy = worldToScreen(cam, size, 0, y)[1];
    if (sy > 12 && sy < height - 24) ctx.fillText(formatLength(y, doc.units, false), 4, sy);
  }
}

/** Add a curve to the current canvas path, using true arcs for circles and arcs. */
function traceCurve(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, c: ResolvedCurve) {
  if (c.kind === 'line') {
    tracePath(ctx, cam, size, [c.a, c.b]);
    return;
  }
  if (c.kind === 'bezier') {
    const s = (p: Vec) => worldToScreen(cam, size, p[0], p[1]);
    const [ax, ay] = s(c.a);
    ctx.moveTo(ax, ay);
    ctx.bezierCurveTo(...s(c.c1), ...s(c.c2), ...s(c.b));
    return;
  }
  const [sx, sy] = worldToScreen(cam, size, c.center[0], c.center[1]);
  const r = c.r * cam.scale;
  if (c.kind === 'circle') {
    ctx.moveTo(sx + r, sy);
    ctx.arc(sx, sy, r, 0, 2 * Math.PI);
    return;
  }
  // Screen Y points down, so a counter-clockwise world arc is drawn anticlockwise from -a0.
  const [ax, ay] = worldToScreen(cam, size, c.start[0], c.start[1]);
  ctx.moveTo(ax, ay);
  ctx.arc(sx, sy, r, -c.a0, -(c.a0 + c.sweep), true);
}

/** Fill the areas that `tint` gives a colour. */
function drawAreas(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, regions: readonly Region[], tint: (r: Region) => string | null) {
  for (const r of regions) {
    const color = tint(r);
    if (!color) continue;
    ctx.beginPath();
    for (const loop of [r.outer, ...r.holes]) {
      tracePath(ctx, cam, size, loop.polygon);
      ctx.closePath();
    }
    ctx.fillStyle = color;
    ctx.fill('evenodd');
  }
}

/** Outline of an area that crossing lines bound: picked, or under the cursor. */
function drawOutline(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, polygon: readonly Vec[], picked: boolean) {
  ctx.beginPath();
  tracePath(ctx, cam, size, polygon);
  ctx.closePath();
  ctx.strokeStyle = picked ? theme.accent : theme.accentLine;
  ctx.lineWidth = picked ? 2.5 : 3;
  ctx.stroke();
}

/** The piece a trim click would remove. */
function drawTrim(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, piece: readonly Vec[]) {
  ctx.beginPath();
  tracePath(ctx, cam, size, piece);
  ctx.strokeStyle = theme.remove;
  ctx.lineWidth = 3.5;
  ctx.stroke();
}

function tracePath(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, pts: readonly Vec[]) {
  pts.forEach((p, i) => {
    const [sx, sy] = worldToScreen(cam, size, p[0], p[1]);
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  });
}

/** Curves drawn with one stroke. Much longer strokes get slower again. */
const AT_ONCE = 50;

/** Whether any of a curve can be on the screen, going by a box round it. */
function inView(cam: Camera2D, size: Size): (c: ResolvedCurve) => boolean {
  const edge = 4;
  const [x0, y1] = screenToWorld(cam, size, -edge, -edge);
  const [x1, y0] = screenToWorld(cam, size, size.width + edge, size.height + edge);
  return (c) => {
    if (c.kind === 'circle' || c.kind === 'arc') return c.center[0] + c.r >= x0 && c.center[0] - c.r <= x1 && c.center[1] + c.r >= y0 && c.center[1] - c.r <= y1;
    // A curve stays within its ends and handles.
    const [p, q] = c.kind === 'line' ? [c.a, c.b] : [c.c1, c.c2];
    return Math.max(c.a[0], c.b[0], p[0], q[0]) >= x0 && Math.min(c.a[0], c.b[0], p[0], q[0]) <= x1 && Math.max(c.a[1], c.b[1], p[1], q[1]) >= y0 && Math.min(c.a[1], c.b[1], p[1], q[1]) <= y1;
  };
}

/** The curves under the cursor. */
function drawHovered(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, doc: BilldDocument, ids: readonly string[]) {
  if (ids.length === 0) return;
  const seen = new Set(doc.layers.filter((l) => l.visible).map((l) => l.id));
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = theme.accentLine;
  ctx.lineWidth = 3;
  for (const id of ids) {
    const c = doc.sketch.curves[id];
    if (!c || !seen.has(c.layerId)) continue;
    ctx.beginPath();
    traceCurve(ctx, cam, size, resolveCurve(doc.sketch, c));
    ctx.stroke();
  }
}

/** A picture painted once and shown again until something it is made from changes. */
class KeptPicture {
  private canvas: HTMLCanvasElement | null = null;
  private of: readonly unknown[] = [];

  show(ctx: CanvasRenderingContext2D, of: readonly unknown[], paint: (ctx: CanvasRenderingContext2D) => void) {
    const { width, height } = ctx.canvas;
    if (!this.canvas || of.length !== this.of.length || of.some((v, i) => v !== this.of[i])) {
      this.canvas ??= document.createElement('canvas');
      this.canvas.width = width;
      this.canvas.height = height;
      const on = this.canvas.getContext('2d');
      if (!on) return paint(ctx);
      on.setTransform(ctx.getTransform());
      this.of = of;
      paint(on);
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.canvas, 0, 0);
    ctx.restore();
  }
}

/** Sketch curves, layer by layer, skipping hidden layers. */
function drawSketch(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, doc: BilldDocument, selection: ReadonlySet<string>, points: boolean, leaveOut?: ReadonlySet<string>, free?: ReadonlySet<string>) {
  const colors = new Map(doc.layers.map((l) => [l.id, l.color]));
  const curves = visibleCurves(doc).filter((c) => !leaveOut?.has(c.id));
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const onScreen = inView(cam, size);
  // Curves of one colour that follow each other go down in one stroke, a handful at a time: much quicker with thousands.
  const strokeAll = (list: readonly ResolvedCurve[], colorOf: (c: ResolvedCurve) => string, width: number) => {
    ctx.lineWidth = width;
    let color: string | null = null;
    let n = 0;
    const flush = () => {
      if (color === null || n === 0) return;
      ctx.strokeStyle = color;
      ctx.stroke();
      n = 0;
    };
    for (const c of list) {
      if (!onScreen(c)) continue;
      const next = colorOf(c);
      if (next !== color || n >= AT_ONCE) flush();
      if (n++ === 0) ctx.beginPath();
      color = next;
      traceCurve(ctx, cam, size, c);
    }
    flush();
  };
  strokeAll(curves.filter((c) => !selection.has(c.id)), (c) => (free?.has(c.id) ? theme.free : colors.get(c.layerId) ?? theme.text), 1.5);
  // Selected on top, in the accent colour.
  strokeAll(curves.filter((c) => selection.has(c.id)), () => theme.accent, 2.5);

  // Sketch points of selected curves.
  if (!points) return;
  ctx.fillStyle = theme.accent;
  const seen = new Set<string>();
  for (const c of Object.values(doc.sketch.curves)) {
    if (!selection.has(c.id)) continue;
    const ids = curveEnds(c) ?? [];
    // Curve handles: a line from each end to its control point.
    if (c.kind === 'bezier') {
      ctx.save();
      ctx.strokeStyle = theme.accentLine;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const [e, h] of [[c.a, c.c1], [c.b, c.c2]] as const) {
        const pe = doc.sketch.points[e]!;
        const ph = doc.sketch.points[h]!;
        tracePath(ctx, cam, size, [[pe.x, pe.y], [ph.x, ph.y]]);
      }
      ctx.stroke();
      for (const h of [c.c1, c.c2]) {
        const ph = doc.sketch.points[h]!;
        const [hx, hy] = worldToScreen(cam, size, ph.x, ph.y);
        ctx.beginPath();
        ctx.arc(hx, hy, 3.5, 0, 2 * Math.PI);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const p = doc.sketch.points[id];
      if (!p) continue;
      const [sx, sy] = worldToScreen(cam, size, p.x, p.y);
      ctx.fillRect(sx - 2.5, sy - 2.5, 5, 5);
    }
  }
}

/**
 * The model from above, each flat area filled by its depth below the top. The
 * colour scale runs over the faces you can see (`levels`); painting is done
 * slab by slab from the bottom up (`layers`), so sloped walls shade smoothly
 * from the face they start at down to their floor with no gaps.
 */
function drawDepth(
  ctx: CanvasRenderingContext2D,
  cam: Camera2D,
  size: Size,
  mode: Exclude<DepthMode, 'off'>,
  levels: readonly { z: number; shapes: readonly Shape[] }[],
  layers: readonly { z: number; shapes: readonly Shape[] }[],
) {
  if (levels.length === 0) return;
  const top = Math.max(...levels.map((l) => l.z));
  const low = Math.min(...levels.map((l) => l.z));
  ctx.save();
  for (const l of layers) {
    ctx.beginPath();
    for (const sh of l.shapes) {
      for (const loop of [sh.outer, ...sh.holes]) {
        tracePath(ctx, cam, size, loop);
        ctx.closePath();
      }
    }
    ctx.fillStyle = depthColor(mode, depthT(l.z, top, low));
    ctx.fill('evenodd');
  }
  ctx.restore();
}

/** The point a drag goes by. */
function drawDragBase(ctx: CanvasRenderingContext2D, [x, y]: Vec) {
  ctx.strokeStyle = theme.accent;
  ctx.fillStyle = theme.canvas;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, 2 * Math.PI);
  ctx.fill();
  ctx.moveTo(x - 8, y);
  ctx.lineTo(x + 8, y);
  ctx.moveTo(x, y - 8);
  ctx.lineTo(x, y + 8);
  ctx.stroke();
}

function drawHandles(ctx: CanvasRenderingContext2D, spots: readonly Vec[]) {
  ctx.save();
  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = theme.accent;
  ctx.lineWidth = 1.5;
  for (const [x, y] of spots) {
    ctx.beginPath();
    ctx.rect(Math.round(x) - 3.5, Math.round(y) - 3.5, 7, 7);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawGhost(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, curves: readonly ResolvedCurve[], solid: boolean) {
  ctx.save();
  ctx.setLineDash(solid ? [] : [6, 4]);
  ctx.strokeStyle = theme.accent;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (const c of curves) traceCurve(ctx, cam, size, c);
  ctx.stroke();
  ctx.restore();
}

function drawPreview(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, shapes: readonly PreviewShape[]) {
  ctx.save();
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = theme.accent;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (const s of shapes) {
    if (s.kind === 'line') tracePath(ctx, cam, size, [s.a, s.b]);
    else if (s.kind === 'bezier') traceCurve(ctx, cam, size, { id: '', layerId: '', ...s });
    else if (s.kind === 'circle') {
      traceCurve(ctx, cam, size, { id: '', layerId: '', kind: 'circle', center: s.center, r: s.r });
    } else {
      const arc = arcThrough(s.start, s.end, s.through);
      if (!arc) continue;
      const a0 = Math.atan2(arc.start[1] - arc.center[1], arc.start[0] - arc.center[0]);
      const a1 = Math.atan2(arc.end[1] - arc.center[1], arc.end[0] - arc.center[0]);
      let sweep = (a1 - a0) % (2 * Math.PI);
      if (sweep <= 0) sweep += 2 * Math.PI;
      traceCurve(ctx, cam, size, { id: '', layerId: '', kind: 'arc', center: arc.center, r: arc.r, a0, sweep, start: arc.start, end: arc.end });
    }
  }
  ctx.stroke();
  ctx.restore();
}

function drawSnap(ctx: CanvasRenderingContext2D, [x, y]: Vec, kind: SnapTarget['kind']) {
  ctx.save();
  ctx.strokeStyle = theme.accent;
  ctx.fillStyle = '#FFFFFF';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  const r = 5;
  if (kind === 'end') ctx.rect(x - r, y - r, 2 * r, 2 * r);
  else if (kind === 'mid') {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y + r);
    ctx.lineTo(x - r, y + r);
    ctx.closePath();
  } else if (kind === 'center') ctx.arc(x, y, r, 0, 2 * Math.PI);
  else if (kind === 'origin') {
    ctx.arc(x, y, r + 1, 0, 2 * Math.PI);
    ctx.moveTo(x - r - 4, y);
    ctx.lineTo(x + r + 4, y);
    ctx.moveTo(x, y - r - 4);
    ctx.lineTo(x, y + r + 4);
  }
  else {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  }
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawLabel(ctx: CanvasRenderingContext2D, [x, y]: Vec, text: string) {
  ctx.save();
  ctx.font = `12px ${theme.font}`;
  const w = ctx.measureText(text).width + 12;
  const lx = x + 14;
  const ly = y + 14;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(lx, ly, w, 20, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = theme.text;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, lx + 6, ly + 10.5);
  ctx.restore();
}

function drawBox(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, from: Vec, to: Vec) {
  const [ax, ay] = worldToScreen(cam, size, from[0], from[1]);
  const [bx, by] = worldToScreen(cam, size, to[0], to[1]);
  const window = to[0] >= from[0];
  ctx.save();
  ctx.fillStyle = window ? 'rgba(23,114,116,0.08)' : 'rgba(46,139,58,0.08)';
  ctx.strokeStyle = window ? theme.accent : theme.axisY;
  ctx.lineWidth = 1;
  if (!window) ctx.setLineDash([5, 3]);
  ctx.fillRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
  ctx.strokeRect(Math.min(ax, bx) + 0.5, Math.min(ay, by) + 0.5, Math.abs(bx - ax), Math.abs(by - ay));
  ctx.restore();
}
