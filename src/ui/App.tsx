import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { applyCommand, type Command } from '../core/commands';
import { profilesFromSelection, selectionFromProfiles } from '../core/picks';
import { buildModel, depthLayers, faceAt, topView } from '../core/solid';
import type { Level, StepKind } from '../core/model';
import type { DepthMode } from '../views/depthColors';
import { BuildBar, type BuildTarget, type FaceSlot } from './BuildBar';
import { DepthControl } from './DepthControl';
import { findLoops, findRegions, loopAt, pointInPolygon } from '../core/regions';
import { pickableCurves } from '../core/sketchQuery';
import { AREA } from '../views/SketchView2D';
import { DEFAULT_OPTIONS, isDrawTool, type ToolId, type ToolOptions } from '../views/tools';
import { ModelView3D, type Projection, type View3DHandle } from '../views/ModelView3D';
import { SketchView2D, type ViewHandle } from '../views/SketchView2D';
import { CamPanel } from './CamPanel';
import { Icon } from './icons';
import { LeftPanel } from './LeftPanel';
import { IMPORT_ACCEPT, importCommand, importedMessage } from './importFile';
import { TracePanel } from './TracePanel';
import { isPicture, PICTURE_ACCEPT, useTrace } from './useTrace';
import { OffsetBar, type Side } from './OffsetBar';
import { distToCurve, resolveCurve } from '../core/sketchQuery';
import { formatLength } from '../core/units';
import type { Vec } from '../core/geometry';
import { SelectionBar } from './SelectionBar';
import { CloseBar } from './CloseBar';
import { NodeBar } from './NodeBar';
import { chainsOf, curvesAtPoints, openShapeCount } from '../core/nodes';
import type { AddCurves } from '../core/sketchCommands';
import { MenuBar, type Menu } from './MenuBar';
import { ENABLED_TOOLS, TOOLS, Toolbar, type ViewMode } from './Toolbar';
import { useDocument, useStore } from './useStore';
import type { Material, Stock, XYZero } from '../core/model';
import { FILE_EXTENSION, parseDocument, serializeDocument } from '../core/file';
import { depthsForShapes, planCam } from '../cam/plan';
import { camModel } from '../cam/recognize';
import { modelHeight, resolveStock } from '../cam/stock';
import { loadMaterials, saveMaterial } from './library';
import { BitsPanel } from './BitList';
import { exportGcode, postJob, simPrograms } from '../cam/export';
import { createGrid, simulate, type SimGrid } from '../cam/sim';
import { MM_PER_INCH } from '../core/units';
import { StockPanel, type StockPick } from './StockPanel';
import { boxSnaps, type CamOverlay, type CamPick } from '../views/camOverlay';
import type { Cam3D } from '../views/ModelView3D';
import { askSavePath, baseName, openFile, saveFiles, saveTo } from './platform';
import { createDocument } from '../core/model';

declare const __APP_VERSION__: string;

export function App() {
  const store = useStore();
  const doc = useDocument();

  // View state: how things are shown on screen. Not part of the model, not saved in the job.
  const [view, setView] = useState<ViewMode>('2d');
  const [projection, setProjection] = useState<Projection>('perspective');
  const [leftOpen, setLeftOpen] = useState(true);
  const [camOpen, setCamOpen] = useState(true);
  const [seen3d, setSeen3d] = useState(false);
  const [about, setAbout] = useState(false);
  const [tool, setTool] = useState<ToolId>('select');
  const [options, setOptions] = useState<ToolOptions>(DEFAULT_OPTIONS);
  const [rawSelection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [offsetOpen, setOffsetOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  /** Editing shapes node by node, and the nodes picked. */
  const [nodesOn, setNodesOn] = useState(false);
  const [rawNodes, setNodes] = useState<ReadonlySet<string>>(new Set());
  /** Width and height of the selection change together. */
  const [lockSize, setLockSize] = useState(false);
  const [ghost, setGhost] = useState<AddCurves | null>(null);
  const [offsetDistance, setOffsetDistance] = useState('');
  const [offsetSide, setOffsetSide] = useState<Side>('out');
  const [build, setBuild] = useState<BuildTarget | null>(null);
  const [buildPreview, setBuildPreview] = useState<Command | null>(null);
  const [depthMode, setDepthMode] = useState<DepthMode>('off');
  /** The build bar box waiting for a face click, and the last face clicked. */
  const [facePick, setFacePick] = useState<FaceSlot | null>(null);
  const [pickedFace, setPickedFace] = useState<{ slot: FaceSlot; level: Level; n: number } | null>(null);
  /** The selection set when a step was opened for editing; while it is unchanged the step keeps its own picks. */
  const editSelection = useRef<ReadonlySet<string> | null>(null);
  const view2d = useRef<ViewHandle>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const pictureInput = useRef<HTMLInputElement>(null);
  const view3d = useRef<View3DHandle>(null);
  // CAM view state: the stock setup being edited, what it is picking, the picked row, the simulation.
  const [stockDraft, setStockDraft] = useState<Stock | null>(null);
  const [stockPick, setStockPick] = useState<StockPick | null>(null);
  const [pickedRow, setPickedRow] = useState<string | null>(null);
  /** The hand-made toolpath whose shapes are being clicked. */
  const [tpShapePick, setTpShapePick] = useState<string | null>(null);
  /** The bit list being edited on the Bits screen (not saved until OK). */
  const [bitsDraft, setBitsDraft] = useState<Material | null>(null);
  const openBits = () => {
    setStockDraft(null);
    setStockPick(null);
    setCamOpen(true);
    setBitsDraft(doc.stock?.material ?? loadMaterials()[0]!);
  };
  const [sim, setSim] = useState<SimGrid | null>(null);
  const [gcodeMenu, setGcodeMenu] = useState(false);
  /** Where the job was last saved or opened from. */
  const [jobPath, setJobPath] = useState<string | null>(null);

  const show = (v: ViewMode) => {
    setView(v);
    if (v === '3d') setSeen3d(true);
  };
  // Selection is view state. Drop anything that was deleted, hidden or locked.
  const pickable = useMemo(() => pickableCurves(doc), [doc]);
  const loops = useMemo(() => findLoops(doc), [doc]);
  const regions = useMemo(() => findRegions(loops), [loops]);
  const selection = useMemo(() => {
    const ok = new Set(pickable.map((c) => c.id));
    for (const r of regions) if (r.outer.curveIds.every((id) => ok.has(id))) ok.add(AREA + r.key);
    const kept = [...rawSelection].filter((id) => ok.has(id));
    return kept.length === rawSelection.size ? rawSelection : new Set(kept);
  }, [rawSelection, pickable, regions]);
  // Curves the selection stands for: picked curves plus the outlines of picked areas.
  const selectedCurves = useMemo(() => {
    const ids = new Set<string>();
    const byKey = new Map(regions.map((r) => [r.key, r]));
    for (const id of selection) {
      if (id.startsWith(AREA)) for (const c of byKey.get(id.slice(AREA.length))?.outer.curveIds ?? []) ids.add(c);
      else ids.add(id);
    }
    return ids;
  }, [selection, regions]);

  const openCount = useMemo(() => openShapeCount(doc, selectedCurves), [doc, selectedCurves]);
  const pickableIds = useMemo(() => pickable.map((c) => c.id), [pickable]);
  // Nodes that are still there, on the shapes being edited.
  const nodes = useMemo(() => {
    if (!nodesOn) return new Set<string>();
    const edited = chainsOf(doc, selectedCurves);
    const at = curvesAtPoints(doc.sketch);
    return new Set([...rawNodes].filter((id) => at.get(id)?.some((c) => edited.has(c.id))));
  }, [nodesOn, rawNodes, doc, selectedCurves]);

  // The model, and the model with the step being built, shown in both views until OK.
  const model = useMemo(() => buildModel(doc), [doc]);
  const previewDoc = useMemo(() => {
    if (!buildPreview) return null;
    const r = applyCommand(doc, buildPreview);
    return r.ok ? r.doc : null;
  }, [doc, buildPreview]);
  const shownModel = useMemo(() => (previewDoc ? buildModel(previewDoc) : model), [previewDoc, model]);
  const previewError = useMemo(() => {
    if (!previewDoc || !buildPreview) return null;
    const id = buildPreview.type === 'updateStep' ? buildPreview.id : previewDoc.steps[previewDoc.steps.length - 1]?.id;
    return shownModel.steps.find((r) => r.id === id)?.error ?? null;
  }, [previewDoc, buildPreview, shownModel]);
  // CAM: worked out from the document (a frame late, so editing stays smooth).
  const camDoc = useDeferredValue(doc);
  const plan = useMemo(() => (camDoc.stock ? planCam(camDoc) : null), [camDoc]);
  /** The document and its plan right now. The plan on screen may still be behind the last edit; G-code must never be. */
  const planNow = () => {
    const now = store.getDocument();
    return { doc: now, plan: now === camDoc ? plan : now.stock ? planCam(now) : null };
  };
  const draftModel = useMemo(() => (stockDraft ? camModel(doc) : null), [stockDraft, doc]);
  const draftBox = useMemo(() => (stockDraft && draftModel ? resolveStock({ ...doc, stock: stockDraft }, draftModel) : null), [stockDraft, draftModel, doc]);
  // The simulation shows one moment of the job; any change to the job ends it.
  useEffect(() => setSim(null), [doc]);
  const camOverlay = useMemo((): CamOverlay | null => {
    const box = stockDraft ? (typeof draftBox === 'string' ? null : draftBox) : plan && typeof plan.stock !== 'string' ? plan.stock : null;
    if (!box && !plan) return null;
    const paths = stockDraft || !plan ? [] : [...plan.rows, ...plan.proposals].filter((r) => !r.toolpath || r.toolpath.enabled).map((r) => ({ moves: r.moves, on: r.spec.key === pickedRow }));
    // While setting up stock from a shape, that shape shows as picked.
    const size = stockDraft?.size;
    const loops = findLoops(doc, true);
    const idsOf = (keys: readonly string[]) => keys.flatMap((k) => loops.find((l) => l.key === k)?.curveIds ?? []);
    // The shapes a hand-made toolpath cuts show as picked while it is picked in the list.
    const tp = stockDraft ? undefined : doc.toolpaths.find((t) => t.shapes && (t.key === pickedRow || t.id === tpShapePick));
    const shapeIds = size?.kind === 'shape' ? idsOf([size.key]) : tp ? idsOf(tp.shapes!) : [];
    return { stock: box, zero: box ? [box.zero.x, box.zero.y] : null, paths, shapeIds };
  }, [doc, stockDraft, draftBox, plan, pickedRow, tpShapePick]);
  const cam3d = useMemo((): Cam3D | null => {
    if (!camOverlay) return null;
    const box = stockDraft ? (typeof draftBox === 'string' ? null : draftBox) : plan && typeof plan.stock !== 'string' ? plan.stock : null;
    return { stock: box, paths: sim ? [] : camOverlay.paths, sim };
  }, [camOverlay, stockDraft, draftBox, plan, sim]);

  // While a face is being picked, shade depths so the faces can be told apart.
  const shownDepth: DepthMode = facePick && depthMode === 'off' ? 'grey' : depthMode;
  const depthLevels = useMemo(() => (shownDepth === 'off' ? [] : topView(shownModel)), [shownDepth, shownModel]);
  const depthPaint = useMemo(() => (shownDepth === 'off' ? [] : depthLayers(shownModel)), [shownDepth, shownModel]);
  const editingStep = build?.stepId ? doc.steps.find((s) => s.id === build.stepId) : undefined;
  const buildProfiles = useMemo(() => {
    if (editingStep && editSelection.current === rawSelection) return editingStep.profiles;
    return profilesFromSelection(selection, loops, regions);
  }, [editingStep, rawSelection, selection, loops, regions]);
  // A step deleted (or undone away) while open closes the bar.
  useEffect(() => {
    if (build?.stepId && !editingStep) setBuild(null);
  }, [build, editingStep]);
  useEffect(() => {
    if (!build) setFacePick(null);
  }, [build]);

  /** Steps above this index can be started from or gone to. */
  const buildIndex = editingStep ? doc.steps.indexOf(editingStep) : doc.steps.length;
  const pickFace = (level: Level | null) => {
    if (!facePick) return;
    if (!level) return showError('Nothing is built there');
    setPickedFace((p) => ({ slot: facePick, level, n: (p?.n ?? 0) + 1 }));
    setFacePick(null);
  };
  // In the feature list while picking: an extrude gives its top, a cut or carve its floor.
  const pickStepFace = (id: string) => {
    const i = doc.steps.findIndex((s) => s.id === id);
    const s = doc.steps[i];
    if (!s) return;
    if (i >= buildIndex) return showError(`${s.name} comes after this step`);
    pickFace({ kind: 'value', stepId: s.id, value: s.kind === 'extrude' ? 'top' : 'bottom' });
  };

  /** Close whatever bar is open over the canvas. */
  const closeBars = () => {
    setOffsetOpen(false);
    setCloseOpen(false);
    setNodesOn(false);
    setBuild(null);
  };
  const openNodes = () => {
    closeBars();
    setTool('select');
    if (view !== '2d') show('2d');
    setNodes(new Set());
    setNodesOn(true);
  };
  const openCloseShapes = () => {
    closeBars();
    setTool('select');
    if (view !== '2d') show('2d');
    setCloseOpen(true);
  };
  /** Change the shapes being edited, and keep them all in edit: a break can leave two where there was one. */
  const editNodes = (cmd: Command): string | null => {
    const before = chainsOf(store.getDocument(), selectedCurves);
    const err = store.dispatch(cmd);
    if (!err) setSelection(chainsOf(store.getDocument(), before));
    return err;
  };
  const deleteNodes = () => {
    if (nodes.size === 0) return;
    const err = editNodes({ type: 'deleteNodes', ids: [...nodes] });
    if (err) showError(err);
    else setNodes(new Set());
  };

  const openBuild = (kind: StepKind) => {
    closeBars();
    setTool('select');
    editSelection.current = null;
    setBuild({ stepId: null, kind });
  };
  const editStep = (id: string) => {
    const step = doc.steps.find((s) => s.id === id);
    if (!step) return;
    closeBars();
    setTool('select');
    const sel = selectionFromProfiles(step.profiles, loops);
    editSelection.current = sel;
    setSelection(sel);
    setBuild({ stepId: id, kind: step.kind });
  };

  const showError = useCallback((message: string) => setToast(message), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), Math.max(3000, toast.length * 70));
    return () => clearTimeout(t);
  }, [toast]);

  // Tracing a picture: view state until Trace adds the shapes.
  const { state: trace, open: openTrace } = useTrace(showError);
  const [cropping, setCropping] = useState(false);
  const tracePicture = async (file: File) => {
    closeBars();
    setTool('select');
    setSelection(new Set());
    setCropping(false);
    closeStockSetup();
    setBitsDraft(null);
    show('2d');
    // With stock set up, the picture starts in the middle of it.
    const st = plan && typeof plan.stock !== 'string' ? plan.stock : null;
    await openTrace(file, st ? [(st.minX + st.maxX) / 2, (st.minY + st.maxY) / 2] : null);
  };
  const closeTrace = () => {
    setCropping(false);
    trace?.close();
  };
  // Show the whole picture when a new one opens or it is cropped.
  const traceImage = trace?.overlay.image;
  useEffect(() => {
    if (!trace) return;
    const { x, y, width, height, scale } = trace.overlay;
    view2d.current?.fit(x, y, x + width * scale, y + height * scale);
  }, [traceImage]);
  const finishTrace = () => {
    const cmd = trace?.command();
    if (!trace || !cmd) return;
    const before = new Set(Object.keys(doc.sketch.curves));
    const err = store.dispatch(cmd);
    if (err) return showError(err);
    closeTrace();
    // Leave the artwork picked and in proportion, as an import does.
    setSelection(new Set(Object.keys(store.getDocument().sketch.curves).filter((id) => !before.has(id))));
    setLockSize(true);
    setToast(`Traced ${trace.shapeCount} shape${trace.shapeCount === 1 ? '' : 's'}.`);
  };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const file = [...(e.clipboardData?.files ?? [])].find(isPicture);
      if (!file) return;
      e.preventDefault();
      void tracePicture(file);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  const pickTool = (id: string) => {
    if (id === 'ext' || id === 'cut' || id === 'carve') {
      if (build && !build.stepId && build.kind === (id === 'ext' ? 'extrude' : id)) return setBuild(null);
      return openBuild(id === 'ext' ? 'extrude' : id);
    }
    if (id === 'nodes') return nodesOn ? setNodesOn(false) : openNodes();
    const offsetWasOpen = offsetOpen;
    closeBars();
    if (id === 'off') {
      if (offsetWasOpen) return;
      setTool('select');
      setOffsetOpen(true);
      return;
    }
    if (id !== 'select' && !isDrawTool(id)) return;
    if (id !== 'select') {
      const layer = doc.layers.find((l) => l.id === doc.activeLayerId);
      if (layer && (layer.locked || !layer.visible)) {
        showError(`${layer.name} is ${layer.locked ? 'locked' : 'hidden'}`);
        return;
      }
      setSelection(new Set());
      if (view !== '2d') show('2d');
    }
    setTool(id);
  };
  // Dragging on the canvas while Offset is open: the distance is how far the pointer is
  // from the nearest selected curve, and the side is Inside when the pointer is inside a shape.
  const offsetDrag = (p: Vec) => {
    let best = Infinity;
    let inside = false;
    for (const id of selectedCurves) {
      const c = doc.sketch.curves[id];
      if (c) best = Math.min(best, distToCurve(resolveCurve(doc.sketch, c), p));
    }
    for (const l of loops) if (l.curveIds.every((id) => selectedCurves.has(id)) && pointInPolygon(p, l.polygon)) inside = true;
    if (!isFinite(best) || best <= 0) return;
    setOffsetDistance(formatLength(best, doc.units, false));
    setOffsetSide(inside ? 'in' : 'out');
  };
  const toolDone = useCallback(() => setTool('select'), []);

  const deleteSelection = () => {
    if (selectedCurves.size === 0) return;
    const err = store.dispatch({ type: 'deleteCurves', ids: [...selectedCurves] });
    if (err) showError(err);
    else setSelection(new Set());
  };
  const selectAll = () => {
    if (nodesOn) return setNodes(new Set(curvesAtPoints(doc.sketch).keys()));
    setTool('select');
    setSelection(new Set(pickable.map((c) => c.id)));
  };

  const importFile = async (file: File) => {
    const out = importCommand(await file.text(), file.name);
    if (typeof out === 'string') return showError(out);
    const err = store.dispatch(out.cmd);
    if (err) return showError(err);
    closeBars();
    setTool('select');
    show('2d');
    // Leave the artwork picked and in proportion, ready to be sized and placed.
    const next = store.getDocument();
    const ids = Object.values(next.sketch.curves).filter((c) => c.layerId === next.activeLayerId).map((c) => c.id);
    setSelection(new Set(ids));
    setLockSize(true);
    setToast(importedMessage(out, next, ids));
    // Show the whole drawing once it is in.
    setTimeout(() => view2d.current?.home(), 50);
  };

  // For the browser tests: show a known area so they can click at known spots.
  useEffect(() => {
    const w = window as unknown as { billdcam?: Record<string, unknown> };
    if (w.billdcam) w.billdcam.fitView = (minX: number, minY: number, maxX: number, maxY: number) => view2d.current?.fit(minX, minY, maxX, maxY);
  }, []);

  // Stock setup: start from the job's stock, or from the model's outline plus 1/2" (shown, not saved until OK).
  const openStockSetup = () => {
    setBitsDraft(null);
    closeBars();
    setTool('select');
    setSim(null);
    setCamOpen(true);
    if (doc.stock) return setStockDraft(doc.stock);
    const outline = [...findLoops(doc, true)].sort((a, b) => b.area - a.area)[0];
    const half = 3 * MM_PER_INCH;
    setStockDraft({
      size: outline ? { kind: 'shape', key: outline.key, margin: 0.5 * MM_PER_INCH } : { kind: 'box', minX: -half, minY: -half, maxX: half, maxY: half },
      thickness: { kind: 'model' },
      modelAt: 'top',
      zZero: 'top',
      xyZero: { kind: 'anchor', fx: 0, fy: 0 },
      safeZ: 0.2 * MM_PER_INCH,
      material: loadMaterials()[0]!,
    });
    if (view !== '2d') show('2d');
  };
  const closeStockSetup = () => {
    setStockDraft(null);
    setStockPick(null);
  };
  const camPick = useMemo((): CamPick | null => {
    const tp = tpShapePick && !stockDraft ? doc.toolpaths.find((t) => t.id === tpShapePick && t.shapes) : undefined;
    if (tp) {
      return {
        kind: 'shape',
        onShape: (p, tol) => {
          // Each click adds a shape, or takes it off again.
          const hit = loopAt(findLoops(doc, true), p, tol);
          if (!hit) return;
          const shapes = tp.shapes!.includes(hit.key) ? tp.shapes!.filter((k) => k !== hit.key) : [...tp.shapes!, hit.key];
          // Depths come from the Cut or Extrude that made the shapes, until the user types their own.
          const keys = ['startDepth', 'startDepthExpr', 'cutDepth', 'cutDepthExpr'] as const;
          const before = plan ? depthsForShapes(doc, plan, tp.shapes!) ?? {} : {};
          const auto = keys.every((k) => tp[k] === undefined || tp[k] === before[k]);
          const after = auto && plan ? depthsForShapes(doc, plan, shapes) : null;
          const depths = auto ? Object.fromEntries(keys.map((k) => [k, after?.[k]])) : {};
          const err = store.dispatch({ type: 'updateToolpath', id: tp.id, patch: { shapes, ...depths } });
          if (err) showError(err);
        },
      };
    }
    if (!stockDraft || !stockPick) return null;
    if (stockPick === 'rect') {
      return {
        kind: 'rect',
        onRect: (a, b) => {
          setStockDraft({ ...stockDraft, size: { kind: 'box', minX: Math.min(a[0], b[0]), minY: Math.min(a[1], b[1]), maxX: Math.max(a[0], b[0]), maxY: Math.max(a[1], b[1]) } });
          setStockPick(null);
        },
      };
    }
    if (stockPick === 'shape') {
      return {
        kind: 'shape',
        onShape: (p, tol) => {
          // A shape whose outline was clicked, else the smallest one around the click.
          const hit = loopAt(findLoops(doc, true), p, tol);
          if (!hit) return showError('Click a closed shape');
          const margin = stockDraft.size.kind === 'shape' ? stockDraft.size.margin : 0.5 * MM_PER_INCH;
          setStockDraft({ ...stockDraft, size: { kind: 'shape', key: hit.key, margin } });
          setStockPick(null);
        },
      };
    }
    const box = typeof draftBox === 'string' || !draftBox ? null : draftBox;
    return {
      kind: 'point',
      snaps: box ? boxSnaps(box) : [],
      onPoint: (t) => {
        let z: XYZero = { kind: 'xy', x: t.p[0], y: t.p[1] };
        if (t.pointId) z = { kind: 'point', pointId: t.pointId };
        else if (box) {
          for (const fx of [0, 0.5, 1] as const)
            for (const fy of [0, 0.5, 1] as const) {
              const ax = box.minX + fx * (box.maxX - box.minX);
              const ay = box.minY + fy * (box.maxY - box.minY);
              if (Math.abs(ax - t.p[0]) < 1e-6 && Math.abs(ay - t.p[1]) < 1e-6) z = { kind: 'anchor', fx, fy };
            }
        }
        setStockDraft({ ...stockDraft, xyZero: z });
        setStockPick(null);
      },
    };
  }, [stockDraft, stockPick, draftBox, doc, showError, tpShapePick, store, plan]);

  /** A shape's name for the stock panel: what it is and its size. */
  const shapeName = (key: string): string | null => {
    const loop = findLoops(doc, true).find((l) => l.key === key);
    if (!loop) return null;
    const xs = loop.polygon.map((p) => p[0]);
    const ys = loop.polygon.map((p) => p[1]);
    const c = doc.sketch.curves[loop.curveIds[0]!];
    const what = loop.curveIds.length === 1 && c?.kind === 'circle' ? 'Circle' : 'Shape';
    return `${what} ${formatLength(Math.max(...xs) - Math.min(...xs), doc.units)} × ${formatLength(Math.max(...ys) - Math.min(...ys), doc.units)}`;
  };
  const jobName = () => (jobPath ? baseName(jobPath).replace(/\.billd$/i, '') : 'job');
  const simulateJob = () => {
    if (sim) return setSim(null);
    const { doc, plan } = planNow();
    if (!plan || typeof plan.stock === 'string') return;
    const job = postJob(doc, plan, jobName());
    if (typeof job === 'string') return showError(job);
    const st = plan.stock;
    const cell = Math.max(0.2, Math.max(st.maxX - st.minX, st.maxY - st.minY) / 700);
    const grid = createGrid(st, st.bottom, st.top, cell);
    const res = simulate(grid, simPrograms(job), st.zero);
    if (typeof res === 'string') return showError(res);
    setSim(grid);
    show('3d');
  };
  const saveGcode = async (mode: 'perBit' | 'single') => {
    setGcodeMenu(false);
    const { doc, plan } = planNow();
    if (!plan) return;
    const files = exportGcode(doc, plan, jobName(), mode);
    if (typeof files === 'string') return showError(files);
    try {
      const where = await saveFiles(files, { name: 'Mach3 G-code', extensions: ['tap', 'nc', 'txt'] }, 'Folder for the G-code files');
      if (where) setToast(files.length === 1 ? `Saved ${where}` : `Saved ${files.length} files to ${where}`);
    } catch (e) {
      showError(String(e));
    }
  };
  const startSaveGcode = () => {
    const { doc, plan } = planNow();
    if (!plan) return;
    const job = postJob(doc, plan, jobName());
    if (typeof job === 'string') return showError(job);
    const bits = new Set(job.operations.map((o) => o.tool.number));
    if (bits.size > 1) setGcodeMenu(true);
    else void saveGcode('perBit');
  };

  const JOB_FILTER = { name: 'BilldCAM job', extensions: [FILE_EXTENSION] };
  const saveJob = async (as: boolean) => {
    try {
      const path = !as && jobPath ? jobPath : await askSavePath(`${jobName()}.${FILE_EXTENSION}`, JOB_FILTER);
      if (!path) return;
      await saveTo(path, serializeDocument(doc));
      setJobPath(path);
      store.markSaved();
      setToast(`Saved ${baseName(path)}`);
    } catch (e) {
      showError(String(e));
    }
  };
  const confirmDiscard = () => !store.isDirty() || window.confirm('Discard changes to this job?');
  const openJob = async () => {
    if (!confirmDiscard()) return;
    try {
      const f = await openFile(JOB_FILTER);
      if (!f) return;
      const next = parseDocument(f.text);
      store.replace(next);
      closeTrace();
      setJobPath(f.path);
      setSelection(new Set());
      closeStockSetup();
      closeBars();
      setTimeout(() => view2d.current?.home(), 50);
    } catch (e) {
      showError(e instanceof Error ? e.message : String(e));
    }
  };
  const newJob = () => {
    if (!confirmDiscard()) return;
    store.replace(createDocument());
    closeTrace();
    setJobPath(null);
    setSelection(new Set());
    closeStockSetup();
    closeBars();
  };

  const home = () => (view === '2d' ? view2d.current?.home() : view3d.current?.home());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        store.undo();
      } else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) {
        e.preventDefault();
        store.redo();
      } else if (mod && key === 's') {
        e.preventDefault();
        void saveJob(e.shiftKey);
      } else if (mod && key === 'o') {
        e.preventDefault();
        void openJob();
      } else if (mod && key === 'i') {
        e.preventDefault();
        importInput.current?.click();
      } else if (mod && key === 't') {
        e.preventDefault();
        pictureInput.current?.click();
      } else if (mod && key === 'a') {
        e.preventDefault();
        selectAll();
      } else if (!mod && e.key === 'Home') {
        e.preventDefault();
        home();
      } else if (!mod && e.key === 'Escape' && cropping) {
        setCropping(false);
      } else if (!mod && e.key === 'Escape' && stockPick) {
        setStockPick(null);
      } else if (!mod && e.key === 'Escape' && nodesOn) {
        if (nodes.size > 0) setNodes(new Set());
        else setNodesOn(false);
      } else if (!mod && e.key === 'Escape' && closeOpen) {
        setCloseOpen(false);
      } else if (!mod && e.key === 'Escape' && offsetOpen) {
        setOffsetOpen(false);
      } else if (!mod && e.key === 'Escape' && facePick) {
        setFacePick(null);
      } else if (!mod && e.key === 'Escape' && build) {
        setBuild(null);
      } else if (!mod && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        if (nodesOn) deleteNodes();
        else deleteSelection();
      } else if (!mod && !e.altKey && e.key.length === 1) {
        const t = TOOLS.find((x) => x.key?.toLowerCase() === key && ENABLED_TOOLS.has(x.id));
        if (t) pickTool(t.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const menus: Menu[] = [
    {
      label: 'File',
      items: [
        { label: 'New', onSelect: newJob },
        { label: 'Open…', shortcut: 'Ctrl+O', onSelect: () => void openJob() },
        { label: 'Save', shortcut: 'Ctrl+S', onSelect: () => void saveJob(false) },
        { label: 'Save as…', shortcut: 'Ctrl+Shift+S', onSelect: () => void saveJob(true) },
        { separator: true, label: '' },
        { label: 'Import SVG or DXF…', shortcut: 'Ctrl+I', onSelect: () => importInput.current?.click() },
        { label: 'Trace picture…', shortcut: 'Ctrl+T', onSelect: () => pictureInput.current?.click() },
      ],
    },
    {
      label: 'Edit',
      items: [
        { label: 'Undo', shortcut: 'Ctrl+Z', disabled: !store.canUndo(), onSelect: store.undo },
        { label: 'Redo', shortcut: 'Ctrl+Y', disabled: !store.canRedo(), onSelect: store.redo },
        { separator: true, label: '' },
        { label: 'Select all', shortcut: 'Ctrl+A', onSelect: selectAll },
        { label: 'Delete', shortcut: 'Del', disabled: selectedCurves.size === 0, onSelect: deleteSelection },
      ],
    },
    {
      label: 'View',
      items: [
        { label: '2D', checked: view === '2d', onSelect: () => show('2d') },
        { label: '3D', checked: view === '3d', onSelect: () => show('3d') },
        { label: 'Home view', shortcut: 'Home', onSelect: home },
        { label: 'Snap to grid', checked: snapToGrid, onSelect: () => setSnapToGrid((v) => !v) },
        { separator: true, label: '' },
        { label: 'Depth: off', checked: depthMode === 'off', onSelect: () => setDepthMode('off') },
        { label: 'Depth: greyscale', checked: depthMode === 'grey', onSelect: () => setDepthMode('grey') },
        { label: 'Depth: heat map', checked: depthMode === 'heat', onSelect: () => setDepthMode('heat') },
        { separator: true, label: '' },
        { label: 'Side panel', checked: leftOpen, onSelect: () => setLeftOpen((o) => !o) },
        { label: 'CAM panel', checked: camOpen, onSelect: () => setCamOpen((o) => !o) },
      ],
    },
    {
      label: 'Sketch',
      items: [...TOOLS.filter((t) => t.id !== 'select' && t.id !== 'ext' && t.id !== 'cut' && t.id !== 'carve').map((t) => ({
        label: t.label,
        shortcut: t.key,
        checked: t.id === 'nodes' ? nodesOn : tool === t.id,
        disabled: !ENABLED_TOOLS.has(t.id),
        onSelect: () => pickTool(t.id),
      })), { separator: true, label: '' }, { label: 'Close shapes…', checked: closeOpen, onSelect: openCloseShapes }],
    },
    {
      label: 'Build',
      items: [
        { label: 'Extrude…', checked: build?.kind === 'extrude' && !build.stepId, onSelect: () => openBuild('extrude') },
        { label: 'Cut…', checked: build?.kind === 'cut' && !build.stepId, onSelect: () => openBuild('cut') },
        { label: 'Carve…', checked: build?.kind === 'carve' && !build.stepId, onSelect: () => openBuild('carve') },
      ],
    },
    {
      label: 'CAM',
      items: [
        { label: 'Stock setup…', onSelect: openStockSetup },
        { label: 'Bits…', onSelect: openBits },
        { label: 'Simulate', checked: !!sim, disabled: !plan?.rows.some((r) => r.toolpath?.enabled), onSelect: simulateJob },
        { label: 'Save G-code…', disabled: !plan?.rows.some((r) => r.toolpath?.enabled), onSelect: startSaveGcode },
      ],
    },
    { label: 'Help', items: [{ label: 'About BilldCAM', onSelect: () => setAbout(true) }] },
  ];

  return (
    <div className="app">
      <input
        ref={importInput}
        type="file"
        accept={IMPORT_ACCEPT}
        hidden
        data-testid="import-file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void importFile(file);
        }}
      />
      <input
        ref={pictureInput}
        type="file"
        accept={PICTURE_ACCEPT}
        hidden
        data-testid="picture-file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void tracePicture(file);
        }}
      />
      <MenuBar
        menus={menus}
        fileName={jobPath ? baseName(jobPath) : 'Untitled.billd'}
        dirty={store.isDirty()}
        units={doc.units}
        onUnits={(units) => store.dispatch({ type: 'setUnits', units })}
      />
      <Toolbar tool={nodesOn ? 'nodes' : offsetOpen ? 'off' : build && !build.stepId ? (build.kind === 'extrude' ? 'ext' : build.kind) : tool} onTool={pickTool} view={view} camOpen={camOpen} onView={show} onToggleCam={() => setCamOpen((o) => !o)} />
      <div className="main">
        <LeftPanel
          doc={doc}
          results={model.steps}
          editingStep={build?.stepId ?? null}
          onEditStep={(id) => (facePick ? pickStepFace(id) : editStep(id))}
          open={leftOpen}
          onToggle={() => setLeftOpen((o) => !o)}
          dispatch={store.dispatch}
          onError={showError}
        />
        <main className="canvas-area">
          <div className="view" style={{ display: view === '2d' ? 'block' : 'none' }}>
            <SketchView2D
              doc={doc}
              ref={view2d}
              tool={tool}
              options={options}
              onOptions={setOptions}
              selection={selection}
              regions={regions}
              ghost={ghost}
              snapToGrid={snapToGrid}
              onSelect={setSelection}
              dispatch={store.dispatch}
              onError={showError}
              onToolDone={toolDone}
              offsetMode={offsetOpen}
              onOffsetDrag={offsetDrag}
              onOffset={() => {
                closeBars();
                setTool('select');
                setOffsetOpen(true);
              }}
              onBuild={openBuild}
              onNodes={openNodes}
              onCloseShapes={openCloseShapes}
              markOpen={closeOpen && selectedCurves.size === 0 ? pickableIds : null}
              nodeMode={nodesOn ? { selected: nodes, onSelect: setNodes, run: editNodes } : null}
              picking={build !== null}
              onPickPoint={facePick ? (p) => pickFace(faceAt(doc, p, buildIndex)) : undefined}
              depth={shownDepth === 'off' ? null : { mode: shownDepth, levels: depthLevels, layers: depthPaint }}
              camOverlay={camOverlay}
              camPick={
                trace && cropping
                  ? {
                      kind: 'rect',
                      onRect: (a, b) => {
                        setCropping(false);
                        trace.cropTo(a, b);
                      },
                    }
                  : camPick
              }
              trace={trace?.overlay ?? null}
            />
          </div>
          {seen3d && (
            <div className="view" style={{ display: view === '3d' ? 'block' : 'none' }}>
              <ModelView3D doc={previewDoc ?? doc} model={shownModel} projection={projection} cam={cam3d} ref={view3d} />
            </div>
          )}
          {view === '2d' && offsetOpen && (
            <OffsetBar
              doc={doc}
              distance={offsetDistance}
              side={offsetSide}
              onDistance={setOffsetDistance}
              onSide={setOffsetSide}
              curveIds={selectedCurves}
              loops={loops}
              onPreview={setGhost}
              onClose={() => setOffsetOpen(false)}
              onApply={(cmd) => {
                const err = store.dispatch(cmd);
                if (err) showError(err);
                else setOffsetOpen(false);
              }}
            />
          )}
          {view === '2d' && closeOpen && (
            <CloseBar
              doc={doc}
              curveIds={selectedCurves.size > 0 ? selectedCurves : pickableIds}
              onPreview={setGhost}
              dispatch={store.dispatch}
              onError={showError}
              onClose={() => setCloseOpen(false)}
            />
          )}
          {view === '2d' && nodesOn && <NodeBar doc={doc} curveIds={selectedCurves} nodes={nodes} onNodes={setNodes} dispatch={editNodes} onError={showError} />}
          {build && (
            <BuildBar
              key={build.stepId ?? `new-${build.kind}`}
              doc={doc}
              target={build}
              picking={facePick}
              onPicking={setFacePick}
              picked={pickedFace}
              profiles={buildProfiles}
              onPreview={setBuildPreview}
              previewError={previewError}
              onClose={() => setBuild(null)}
              onApply={(cmd) => {
                const err = store.dispatch(cmd);
                if (err) return showError(err);
                setBuild(null);
                setSelection(new Set());
              }}
            />
          )}
          {view === '2d' && (
            <DepthControl mode={shownDepth} onMode={setDepthMode} levels={depthLevels} units={doc.units} />
          )}
          {view === '2d' && !offsetOpen && !closeOpen && !nodesOn && !build && tool === 'select' && selectedCurves.size > 0 && (
            <SelectionBar doc={doc} selection={selectedCurves} count={selection.size} lock={lockSize} onLock={setLockSize} open={openCount} onCloseShapes={openCloseShapes} dispatch={store.dispatch} onError={showError} />
          )}
          {toast && (
            <div className="toast" role="status">
              {toast}
            </div>
          )}
          <div className="view-buttons">
            {view === '3d' && (
              <>
                <div className="seg-group" role="group" aria-label="Projection">
                  {(['perspective', 'orthographic'] as const).map((p) => (
                    <button
                      key={p}
                      className={'seg' + (projection === p ? ' on' : '')}
                      aria-pressed={projection === p}
                      onClick={() => setProjection(p)}
                    >
                      {p === 'perspective' ? 'Perspective' : 'Orthographic'}
                    </button>
                  ))}
                </div>
                <button
                  className="btn small"
                  onClick={() => {
                    setProjection('orthographic');
                    view3d.current?.setView('top');
                  }}
                >
                  Top
                </button>
                <button
                  className="btn small"
                  onClick={() => {
                    setProjection('orthographic');
                    view3d.current?.setView('front');
                  }}
                >
                  Front
                </button>
                <button className="btn small" onClick={() => view3d.current?.setView('iso')}>
                  Iso
                </button>
              </>
            )}
            <button className="btn small icon" onClick={home} aria-label="Home view" title="Home view">
              <Icon name="home" />
            </button>
          </div>
        </main>
        {trace && (
          <TracePanel
            units={doc.units}
            trace={trace}
            cropping={cropping}
            onCropping={(on) => {
              if (on && view !== '2d') show('2d');
              setCropping(on);
            }}
            onOpen={() => pictureInput.current?.click()}
            onTrace={finishTrace}
            onCancel={closeTrace}
          />
        )}
        {/* Kept in place while a picture is traced, so it comes back as it was. */}
        <div style={{ display: trace ? 'none' : 'contents' }}>
          <CamPanel
            doc={doc}
            plan={plan}
            open={camOpen}
            onToggle={() => setCamOpen((o) => !o)}
            onSetUpStock={openStockSetup}
            picked={pickedRow}
            onPick={setPickedRow}
            dispatch={store.dispatch}
            onError={showError}
            simulating={!!sim}
            onSimulate={simulateJob}
            onSave={startSaveGcode}
            onEditBits={openBits}
            bitsSetup={
              bitsDraft && (
                <BitsPanel
                  units={doc.units}
                  material={bitsDraft}
                  onChange={setBitsDraft}
                  onCancel={() => setBitsDraft(null)}
                  onOK={() => {
                    if (doc.stock) {
                      const err = store.dispatch({ type: 'setStock', stock: { ...doc.stock, material: bitsDraft } });
                      if (err) return showError(err);
                    }
                    saveMaterial(bitsDraft);
                    setBitsDraft(null);
                  }}
                />
              )
            }
            shapePick={tpShapePick}
            onShapePick={(id) => {
              if (id && view !== '2d') show('2d');
              setTpShapePick(id);
            }}
            onSavedToBit={() => {
              const m = store.getDocument().stock?.material;
              if (m) saveMaterial(m);
            }}
            stockSetup={
              stockDraft && (
                <StockPanel
                  doc={doc}
                  draft={stockDraft}
                  box={draftBox ?? 'Working…'}
                  modelHeight={draftModel ? modelHeight(draftModel) : null}
                  shapeName={stockDraft.size.kind === 'shape' ? shapeName(stockDraft.size.key) : null}
                  picking={stockPick}
                  onPicking={(p) => {
                    // Picks happen in the 2D view.
                    if (p && view !== '2d') show('2d');
                    setStockPick(p);
                  }}
                  onDraft={setStockDraft}
                  existing={!!doc.stock}
                  onRemove={() => {
                    const err = store.dispatch({ type: 'clearStock' });
                    if (err) showError(err);
                    else closeStockSetup();
                  }}
                  onCancel={closeStockSetup}
                  onOK={() => {
                    const err = store.dispatch({ type: 'setStock', stock: stockDraft });
                    if (err) return showError(err);
                    // Bits and numbers carry over to the next job.
                    saveMaterial(stockDraft.material);
                    closeStockSetup();
                  }}
                />
              )
            }
          />
        </div>
      </div>
      {gcodeMenu && (
        <div className="modal-back" onClick={() => setGcodeMenu(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="gcode-title" onClick={(e) => e.stopPropagation()}>
            <div id="gcode-title" className="strong">
              Save G-code
            </div>
            <p>This job uses more than one bit.</p>
            <div className="modal-foot gap">
              <button className="btn" onClick={() => setGcodeMenu(false)}>
                Cancel
              </button>
              <button className="btn" onClick={() => void saveGcode('single')}>
                One file, tool changes
              </button>
              <button className="btn pri" autoFocus onClick={() => void saveGcode('perBit')}>
                One file per bit
              </button>
            </div>
          </div>
        </div>
      )}
      {about && (
        <div className="modal-back" onClick={() => setAbout(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="about-title" onClick={(e) => e.stopPropagation()}>
            <div id="about-title" className="brand big">
              Billd<span>CAM</span>
            </div>
            <div className="muted">Version {__APP_VERSION__}</div>
            <p>Free, open source CAD/CAM for CNC routers. Apache License 2.0.</p>
            <div className="modal-foot">
              <button className="btn pri" autoFocus onClick={() => setAbout(false)}>
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
