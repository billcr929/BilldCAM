import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { applyCommand, type Command } from '../core/commands';
import { profilesFromSelection, selectionFromProfiles, toolpathShapes } from '../core/picks';
import { buildModel, depthLayers, faceAt, topView } from '../core/solid';
import type { Level, OpKind, StepKind } from '../core/model';
import type { DepthMode } from '../views/depthColors';
import { BuildBar, type BuildTarget, type FaceSlot } from './BuildBar';
import { DepthControl } from './DepthControl';
import { connectedChain, findLoops, findRegions, loopAt, pointInPolygon } from '../core/regions';
import { pickableCurves } from '../core/sketchQuery';
import { AREA } from '../views/SketchView2D';
import { DEFAULT_OPTIONS, isDrawTool, type ToolId, type ToolOptions } from '../views/tools';
import { ModelView3D, type Projection, type View3DHandle } from '../views/ModelView3D';
import { SketchView2D, type ViewHandle } from '../views/SketchView2D';
import { ALL_OPS, CamPanel, OP_NAMES } from './CamPanel';
import { Icon } from './icons';
import { LeftPanel } from './LeftPanel';
import { IMPORT_ACCEPT, importCommand } from './importFile';
import { OffsetBar, type Side } from './OffsetBar';
import { distToCurve, resolveCurve } from '../core/sketchQuery';
import { formatLength } from '../core/units';
import type { Vec } from '../core/geometry';
import { SelectionBar } from './SelectionBar';
import type { AddCurves } from '../core/sketchCommands';
import { MenuBar, type Menu } from './MenuBar';
import { ENABLED_TOOLS, TOOLS, Toolbar, type ViewMode } from './Toolbar';
import { useDocument, useStore } from './useStore';
import type { Material, Stock, XYZero } from '../core/model';
import { FILE_EXTENSION, parseDocument, serializeDocument } from '../core/file';
import { depthsForShapes, planCam } from '../cam/plan';
import { camModel } from '../cam/recognize';
import { boardSpan, jobBounds, modelHeight, resolveStock, stockRect } from '../cam/stock';
import { activeBoard, nextBoardName, setupOf, withNewBoard } from '../core/boardCommands';
import { boardBoxes, boardsOfShapes, makeRoom, modelOnBoard, moveBoardCommand, nextBoardSpot, partsOffBoards, splitCommand } from '../cam/boards';
import { loadMaterials, saveMaterial } from './library';
import { BitsPanel } from './BitList';
import { exportBoards, exportGcode, exportSheets, postJob, simPrograms } from '../cam/export';
import { rekeyHoles } from '../cam/sheets';
import { findParts, partsToNest, nestCommand, nestInput, partLines, pitchFor, placementMove } from '../nest/parts';
import { apply } from '../core/editCommands';
import { NestPanel, TURN_ANGLES, draftBox as nestBox, type NestDraft } from './NestPanel';
import { useNest } from './useNest';
import { Seg } from './fields';
import { createGrid, simulate, type SimGrid } from '../cam/sim';
import { MM_PER_INCH } from '../core/units';
import { StockPanel, type StockPick } from './StockPanel';
import { boxSnaps, type BoardLabel, type CamOverlay, type CamPick, type SheetBox } from '../views/camOverlay';
import type { Cam3D } from '../views/ModelView3D';
import { askSavePath, baseName, installFusionAddin, openFile, saveFiles, saveTo, sentFile } from './platform';
import { FusionDialog } from './FusionDialog';
import { PARTS_EXTENSION, parseParts } from '../fusion/read';
import { readImport, type FusionImport } from '../fusion/place';
import { createDocument } from '../core/model';

declare const __APP_VERSION__: string;

/**
 * Stock setup for a new job: the sizes are empty, for the user to enter. The
 * board's front left corner sits at 0,0, where X/Y zero starts too.
 */
function emptyStock(): Stock {
  return {
    size: { kind: 'box', minX: 0, minY: 0, maxX: NaN, maxY: NaN },
    thickness: { kind: 'custom', t: NaN },
    modelAt: 'top',
    zZero: 'top',
    xyZero: { kind: 'anchor', fx: 0, fy: 0 },
    safeZ: 0.2 * MM_PER_INCH,
    material: loadMaterials()[0]!,
  };
}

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
  /** What came from Fusion, while the user picks what to bring in. */
  const [fromFusion, setFromFusion] = useState<FusionImport | null>(null);
  /** Where the Fusion add-in was just installed. */
  const [addinAt, setAddinAt] = useState<string | null>(null);
  const [tool, setTool] = useState<ToolId>('select');
  const [options, setOptions] = useState<ToolOptions>(DEFAULT_OPTIONS);
  const [rawSelection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [offsetOpen, setOffsetOpen] = useState(false);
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
  const view3d = useRef<View3DHandle>(null);
  // CAM view state: the stock setup being edited, what it is picking, the picked row, the simulation.
  // A new job opens on stock setup. `untouchedStock` is that empty setup, until something in it changes.
  const [untouchedStock, setUntouchedStock] = useState<Stock | null>(emptyStock);
  const [stockDraft, setStockDraft] = useState<Stock | null>(untouchedStock);
  const [stockPick, setStockPick] = useState<StockPick | null>(null);
  const [pickedRow, setPickedRow] = useState<string | null>(null);
  /** The hand-made toolpath whose shapes are being clicked. */
  const [tpShapePick, setTpShapePick] = useState<string | null>(null);
  /** The toolpath whose settings are open in the CAM panel. */
  const [openToolpath, setOpenToolpath] = useState<string | null>(null);
  /** The bit list being edited on the Bits screen (not saved until OK). */
  const [bitsDraft, setBitsDraft] = useState<Material | null>(null);
  const openBits = () => {
    setStockDraft(null);
    setStockPick(null);
    setNestDraft(null);
    setCamOpen(true);
    setBitsDraft(doc.stock?.material ?? loadMaterials()[0]!);
  };
  const [sim, setSim] = useState<SimGrid | null>(null);
  /** Nest settings while the panel is open. The last ones used come back next time. */
  const [nestDraft, setNestDraft] = useState<NestDraft | null>(null);
  const lastNest = useRef<Pick<NestDraft, 'gap' | 'edge' | 'turns'> | null>(null);
  const [gcodeMenu, setGcodeMenu] = useState(false);
  /** Save G-code for the open board only, or for every board. */
  const [saveAll, setSaveAll] = useState(false);
  /** Stock setup is for a new board, not the open one. */
  const [addingBoard, setAddingBoard] = useState(false);
  /** The board name being typed in stock setup; null while it is unchanged. */
  const [boardName, setBoardName] = useState<string | null>(null);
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
  /** The job as it would be with the stock setup being edited, and the boards pushed aside to make room for it. */
  const draft = useMemo(() => {
    if (!stockDraft) return null;
    const put = addingBoard ? withNewBoard(doc, stockDraft, nextBoardName(doc)) : { ...doc, stock: stockDraft, sheets: doc.boards && doc.sheets ? { ...doc.sheets, active: 0 } : undefined };
    const open = activeBoard(put);
    const span = open && boardSpan(put, open);
    // Before the change, a new board has no size yet.
    const before = addingBoard ? withNewBoard(doc, { ...stockDraft, size: emptyStock().size }, nextBoardName(doc)) : doc;
    const pushes = span && typeof span !== 'string' ? makeRoom(before, span) : [];
    if (typeof pushes === 'string' || !pushes.length) return { doc: put, pushes };
    const r = applyCommand(put, { type: 'batch', commands: pushes });
    return { doc: r.ok ? r.doc : put, pushes };
  }, [stockDraft, addingBoard, doc]);
  const draftModel = useMemo(() => (draft ? modelOnBoard(draft.doc, camModel(draft.doc)) : null), [draft]);
  const draftBox = useMemo(() => (draft && draftModel ? resolveStock(draft.doc, draftModel) : null), [draft, draftModel]);
  /** Every board of the job as shown now, with its stock worked out. */
  const boards = useMemo(() => {
    const d = draft?.doc ?? camDoc;
    return d.boards ? boardBoxes(d, camModel(d)) : [];
  }, [draft, camDoc]);
  const offBoards = useMemo(() => partsOffBoards(camDoc, camModel(camDoc)), [camDoc]);
  // Another board opened (from the list, the canvas, or by undo): what was open for the last one closes.
  const openId = activeBoard(doc)?.id ?? null;
  const lastOpen = useRef(openId);
  useEffect(() => {
    if (lastOpen.current === openId) return;
    lastOpen.current = openId;
    closeStockSetup();
    setBitsDraft(null);
    setNestDraft(null);
    const { toolpaths } = store.getDocument();
    const here = (id: string | null) => (toolpaths.some((t) => t.id === id || t.key === id) ? id : null);
    setTpShapePick(here);
    setPickedRow(here);
    setOpenToolpath(here);
  }, [openId, store]);
  // Bring a new board into view once its size is known.
  const newBoardBox = addingBoard && draft && draftBox && typeof draftBox !== 'string' ? [draftBox.minX, draftBox.minY, draftBox.maxX, draftBox.maxY].join() : '';
  useEffect(() => {
    const b = newBoardBox && draft ? jobBounds(draft.doc) : null;
    if (b) view2d.current?.fit(b.minX, b.minY, b.maxX, b.maxY);
    // Only when the board's box changes, so panning isn't undone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newBoardBox]);
  // The simulation shows one moment of the job; any change to the job ends it.
  useEffect(() => setSim(null), [doc]);
  const nesting = nestDraft !== null;
  const nestParts = useMemo(() => (nesting ? partsToNest(doc, selectedCurves) : null), [nesting, doc, selectedCurves]);
  const nestAsk = useMemo(() => {
    if (!nestDraft || !nestParts) return null;
    const box = nestBox(nestDraft);
    if (!box) return 'Enter the sheet size';
    if (nestParts.parts.length === 0) return 'No parts';
    return nestInput(doc, nestParts, nestParts.parts.map((p) => nestDraft.qty[p.key] ?? 1), { box, gap: nestDraft.gap, edge: nestDraft.edge, angles: TURN_ANGLES[nestDraft.turns] });
  }, [nestDraft, nestParts, doc]);
  const nestState = useNest(nestAsk);
  const nestLines = useMemo(() => nestParts?.parts.map((p) => partLines(doc, p)) ?? [], [nestParts, doc]);
  const nestOverlay = useMemo((): CamOverlay['nest'] | null => {
    if (!nestDraft || !nestParts) return null;
    const box = nestBox(nestDraft);
    if (!box) return { sheets: [], lines: [] };
    const pitch = pitchFor(doc, box);
    const n = Math.max(1, nestState.result?.sheets ?? 1);
    const sheets = Array.from({ length: n }, (_, k): SheetBox => ({ ...box, minX: box.minX + k * pitch, maxX: box.maxX + k * pitch, name: `Sheet ${k + 1}` }));
    // Parts staying put show where they are; with no layout yet, only the sheet does.
    const still = nestState.result ? [...nestParts.rest, ...nestParts.parts.filter((p) => nestDraft.qty[p.key] === 0)].flatMap((p) => partLines(doc, p)) : [];
    const placed = (nestState.result?.placed ?? []).flatMap((p) => {
      const m = placementMove(p, box, pitch);
      return nestLines[p.part]!.map((line) => line.map((q) => apply(m, q)));
    });
    return { sheets, lines: [...still, ...placed] };
  }, [nestDraft, nestParts, nestState.result, nestLines, doc]);
  // Bring the sheets into view when nesting opens and whenever their number or size changes.
  const nestView = nestOverlay?.sheets.length ? [nestOverlay.sheets[0]!.minX, nestOverlay.sheets[0]!.minY, nestOverlay.sheets[nestOverlay.sheets.length - 1]!.maxX, nestOverlay.sheets[0]!.maxY].join() : '';
  useEffect(() => {
    if (!nestView) return;
    const [a, b, c, d] = nestView.split(',').map(Number) as [number, number, number, number];
    view2d.current?.fit(a, b, c, d);
  }, [nestView]);
  const camOverlay = useMemo((): CamOverlay | null => {
    if (nestOverlay) return { stock: null, zero: null, paths: [], nest: nestOverlay };
    const box = stockDraft ? (typeof draftBox === 'string' ? null : draftBox) : plan && typeof plan.stock !== 'string' ? plan.stock : null;
    // A board with no thickness yet still shows from above.
    const flat = stockDraft && !box ? stockRect(doc, stockDraft) : null;
    const outline = box ?? (typeof flat === 'string' ? null : flat);
    const nest = doc.sheets;
    const first = nest && nest.count > 1 && !stockDraft ? (doc.stock ? stockRect(doc, doc.stock) : nest.box) : null;
    const sheets: SheetBox[] = [];
    if (nest && first && typeof first !== 'string')
      for (let k = 0; k < nest.count; k++) if (k !== nest.active || !box) sheets.push({ ...first, minX: first.minX + k * nest.pitch, maxX: first.maxX + k * nest.pitch, name: '' });
    const labels: BoardLabel[] = [];
    const label = (board: string | null, name: string, first: { minX: number; maxY: number }, s: typeof nest, open: boolean) => {
      for (let k = 0; k < (s?.count ?? 1); k++) {
        const many = (s?.count ?? 1) > 1;
        labels.push({ board, sheet: many ? k : null, text: [name, many ? `Sheet ${k + 1}` : ''].filter(Boolean).join(' · '), on: open && (!many || s!.active === k), at: [first.minX + k * (s?.pitch ?? 0), first.maxY] });
      }
    };
    if (first && typeof first !== 'string' && !openId) label(null, '', first, nest, true);
    const shown = draft?.doc ?? doc;
    for (const board of shown.boards ?? []) {
      const setup = setupOf(shown, board);
      const r = stockRect(shown, setup.stock);
      if (typeof r === 'string') continue;
      label(board.id, board.setup === null && boardName !== null ? boardName : board.name, r, setup.sheets, board.setup === null);
      if (board.setup) for (let k = 0; k < (setup.sheets?.count ?? 1); k++) sheets.push({ ...r, minX: r.minX + k * (setup.sheets?.pitch ?? 0), maxX: r.maxX + k * (setup.sheets?.pitch ?? 0), name: '', board: board.id });
    }
    if (!outline && !plan) return sheets.length ? { stock: null, zero: null, paths: [], sheets, labels } : null;
    const paths = stockDraft || !plan ? [] : [...plan.rows, ...plan.proposals].filter((r) => !r.toolpath || r.toolpath.enabled).map((r) => ({ moves: r.moves, on: r.spec.key === pickedRow }));
    // While setting up stock from a shape, that shape shows as picked.
    const size = stockDraft?.size;
    const loops = findLoops(doc, true);
    const idsOf = (keys: readonly string[]) => keys.flatMap((k) => loops.find((l) => l.key === k)?.curveIds ?? []);
    // The shapes a hand-made toolpath cuts show as picked while it is picked in the list.
    const tp = stockDraft ? undefined : doc.toolpaths.find((t) => t.shapes && (t.key === pickedRow || t.id === tpShapePick));
    const shapeIds = size?.kind === 'shape' ? idsOf([size.key]) : tp ? idsOf(tp.shapes!) : [];
    return { stock: outline, zero: box ? [box.zero.x, box.zero.y] : null, paths, shapeIds, sheets, labels };
  }, [nestOverlay, doc, draft, openId, boardName, stockDraft, draftBox, plan, pickedRow, tpShapePick]);
  const cam3d = useMemo((): Cam3D | null => {
    if (!camOverlay) return null;
    const box = stockDraft ? (typeof draftBox === 'string' ? null : draftBox) : plan && typeof plan.stock !== 'string' ? plan.stock : null;
    const others = boards.flatMap((b) => (b.board.setup && typeof b.stock !== 'string' ? [b.stock] : []));
    return { stock: box, others, paths: sim ? [] : camOverlay.paths, sim };
  }, [camOverlay, boards, stockDraft, draftBox, plan, sim]);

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

  const openBuild = (kind: StepKind) => {
    setNestDraft(null);
    setOffsetOpen(false);
    setTool('select');
    editSelection.current = null;
    // Building instead: stock is then set up from the model, so the empty setup steps aside.
    if (stockDraft && stockDraft === untouchedStock) closeStockSetup();
    setBuild({ stepId: null, kind });
  };
  const editStep = (id: string) => {
    const step = doc.steps.find((s) => s.id === id);
    if (!step) return;
    setNestDraft(null);
    setOffsetOpen(false);
    setTool('select');
    const sel = selectionFromProfiles(step.profiles, loops);
    editSelection.current = sel;
    setSelection(sel);
    setBuild({ stepId: id, kind: step.kind });
  };

  const showError = useCallback((message: string) => setToast(message), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(t);
  }, [toast]);

  const pickTool = (id: string) => {
    if (id === 'ext' || id === 'cut' || id === 'carve') {
      setNestDraft(null);
      if (build && !build.stepId && build.kind === (id === 'ext' ? 'extrude' : id)) return setBuild(null);
      return openBuild(id === 'ext' ? 'extrude' : id);
    }
    setBuild(null);
    if (id === 'nest') return nesting ? setNestDraft(null) : openNest();
    setNestDraft(null);
    if (id === 'off') {
      if (offsetOpen) return setOffsetOpen(false);
      setTool('select');
      setOffsetOpen(true);
      return;
    }
    if (id !== 'select' && !isDrawTool(id)) return;
    setOffsetOpen(false);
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
    setTool('select');
    setSelection(new Set(pickable.map((c) => c.id)));
  };

  const importFile = async (file: File) => {
    const out = importCommand(await file.text(), file.name);
    if (typeof out === 'string') return showError(out);
    const err = store.dispatch(out.cmd);
    if (err) return showError(err);
    setTool('select');
    setSelection(new Set());
    show('2d');
    setToast(out.message);
    // Show the whole drawing once it is in.
    setTimeout(() => view2d.current?.home(), 50);
  };

  const readFusion = (text: string) => {
    try {
      setFromFusion(readImport(parseParts(text), store.getDocument()));
    } catch (e) {
      showError(e instanceof Error ? e.message : String(e));
    }
  };
  const importFusion = async () => {
    try {
      const f = await openFile({ name: 'Parts from Fusion', extensions: [PARTS_EXTENSION] });
      if (f) readFusion(f.text);
    } catch (e) {
      showError(String(e));
    }
  };
  const addFromFusion = (cmd: Command) => {
    const err = store.dispatch(cmd);
    if (err) return showError(err);
    setFromFusion(null);
    closeStockSetup();
    setNestDraft(null);
    setBitsDraft(null);
    setBuild(null);
    setTool('select');
    setSelection(new Set());
    setTimeout(() => (view === '2d' ? view2d.current?.home() : view3d.current?.home()), 50);
  };
  const installAddin = async () => {
    try {
      setAddinAt(await installFusionAddin());
    } catch (e) {
      showError(e instanceof Error ? e.message : String(e));
    }
  };
  // Started by the add-in's Send button: show what it sent. Only once, though effects can run twice.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    sentFile().then((f) => f && readFusion(f.text), (e) => showError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // For the browser tests: show a known area so they can click at known spots.
  useEffect(() => {
    const w = window as unknown as { billdcam?: Record<string, unknown> };
    if (w.billdcam) w.billdcam.fitView = (minX: number, minY: number, maxX: number, maxY: number) => view2d.current?.fit(minX, minY, maxX, maxY);
  }, []);

  // Stock setup: start from the job's stock, or from the model's outline plus 1/2" (shown, not saved until OK).
  const openNest = () => {
    setBitsDraft(null);
    closeStockSetup();
    setTpShapePick(null);
    setBuild(null);
    setOffsetOpen(false);
    setTool('select');
    setSim(null);
    setCamOpen(true);
    if (view !== '2d') show('2d');
    // The sheet: the stock, else the last nest's, else a rectangle drawn around the parts.
    const rect = doc.stock ? stockRect(doc, doc.stock) : doc.sheets?.box ?? findParts(doc, new Set()).sheet;
    const box = typeof rect === 'string' ? null : rect;
    const bit = doc.stock?.material.tools.find((t) => t.id === doc.stock!.material.profileTool)?.diameter ?? 0.25 * MM_PER_INCH;
    setNestDraft({
      width: box ? box.maxX - box.minX : null,
      length: box ? box.maxY - box.minY : null,
      x: box?.minX ?? 0,
      y: box?.minY ?? 0,
      gap: bit + 0.125 * MM_PER_INCH,
      edge: 0.5 * MM_PER_INCH,
      turns: '90',
      ...lastNest.current,
      qty: {},
    });
  };
  const applyLayout = () => {
    const box = nestDraft && nestBox(nestDraft);
    if (!nestDraft || !box || !nestParts || !nestState.result) return;
    const { plan } = planNow();
    const cmd = nestCommand(doc, nestParts, nestState.result, box, plan ? rekeyHoles(plan, doc.toolpaths) : undefined);
    // Boards standing where the sheets go move aside; the parts being nested are placed by the nest itself.
    const span = { ...box, maxX: box.maxX + (cmd.sheets.count - 1) * cmd.sheets.pitch };
    const pushes = makeRoom(doc, span, new Set(cmd.moves.flatMap((m) => m.ids)));
    if (typeof pushes === 'string') return showError(pushes);
    const err = store.dispatch(pushes.length ? { type: 'batch', commands: [...pushes, cmd] } : cmd);
    if (err) return showError(err);
    lastNest.current = { gap: nestDraft.gap, edge: nestDraft.edge, turns: nestDraft.turns };
    setNestDraft(null);
    setSelection(new Set());
    if (store.getDocument().toolpaths.length < doc.toolpaths.length) setToast('Holes from one cut now share a toolpath');
  };
  // Stock setup: start from the job's stock, or from the biggest outline plus 1/2" (shown, not saved until OK).
  // Sizes that can't be read from the drawing or the model are left empty.
  const openStockSetup = () => {
    setAddingBoard(false);
    setBoardName(null);
    setNestDraft(null);
    setBitsDraft(null);
    setBuild(null);
    setOffsetOpen(false);
    setTool('select');
    setSim(null);
    setCamOpen(true);
    if (doc.stock) return setStockDraft(doc.stock);
    const outline = [...findLoops(doc, true)].sort((a, b) => b.area - a.area)[0];
    const empty = emptyStock();
    setStockDraft({
      ...empty,
      size: doc.sheets ? { kind: 'box', ...doc.sheets.box } : outline ? { kind: 'shape', key: outline.key, margin: 0.5 * MM_PER_INCH } : empty.size,
      thickness: modelHeight(camModel(doc)) !== null ? { kind: 'model' } : empty.thickness,
    });
    if (view !== '2d') show('2d');
  };
  /** Stock setup for one more board: its size is empty; zero, safe Z and material start as the open board's. */
  const addBoard = () => {
    if (!doc.stock) return openStockSetup();
    openStockSetup();
    const empty = emptyStock();
    const { x, y } = nextBoardSpot(doc);
    const { zZero, xyZero, safeZ, material } = doc.stock;
    setStockDraft({ ...empty, size: { kind: 'box', minX: x, minY: y, maxX: NaN, maxY: NaN }, zZero, xyZero: xyZero.kind === 'anchor' ? xyZero : empty.xyZero, safeZ, material });
    setAddingBoard(true);
    if (view !== '2d') show('2d');
  };
  const openBoardSheet = (board: string | null, sheet: number | null) => {
    if (board && board !== openId) {
      const err = store.dispatch({ type: 'setActiveBoard', id: board });
      if (err) return showError(err);
    }
    if (sheet !== null && store.getDocument().sheets) store.dispatch({ type: 'setActiveSheet', index: sheet });
  };
  const splitSheets = () => {
    const cmd = splitCommand(doc);
    const err = typeof cmd === 'string' ? cmd : store.dispatch(cmd);
    if (err) showError(err);
  };
  const closeStockSetup = () => {
    setAddingBoard(false);
    setBoardName(null);
    setStockDraft(null);
    setStockPick(null);
  };
  /** A toolpath straight from the drawing: it cuts the selected shapes, or waits for them to be clicked. */
  const newToolpath = (op: OpKind, picked: ReadonlySet<string> = selection) => {
    setCamOpen(true);
    if (!doc.stock) {
      if (!stockDraft) openStockSetup();
      return showError('Set up stock first');
    }
    if (stockDraft) return showError('Stock setup is still open');
    if (bitsDraft) return showError('The bit list is still open');
    // One line of a shape stands for the whole shape.
    const whole = new Set([...picked].flatMap((id) => (id.startsWith(AREA) ? [id] : connectedChain(doc, id))));
    const shapes = toolpathShapes(whole, findLoops(doc, true), regions, op);
    // The toolpath goes with the board the shapes are on.
    const on = doc.boards ? [...boardsOfShapes(doc, shapes)] : [];
    if (on.length > 1) return showError('Those shapes are on different stock');
    if (on[0]) openBoardSheet(on[0], null);
    const { doc: now, plan } = planNow();
    const material = now.stock!.material;
    const depths = plan ? depthsForShapes(now, plan, shapes) : null;
    const id = `T${now.nextId}`;
    const n = now.toolpaths.filter((t) => t.op === op).length + 1;
    const err = store.dispatch({
      type: 'addToolpath',
      toolpath: { name: `${OP_NAMES[op]} ${n}`, op, toolId: op === 'pocket' ? material.pocketTool : material.profileTool, direction: 'climb', tabs: 0, enabled: true, shapes, ...depths },
    });
    if (err) return showError(err);
    if (picked.size > 0 && shapes.length === 0) showError('Nothing closed is selected');
    setBuild(null);
    setNestDraft(null);
    setOffsetOpen(false);
    setTool('select');
    setOpenToolpath(id);
    setPickedRow(id);
    if (shapes.length === 0 && view !== '2d') show('2d');
    setTpShapePick(shapes.length === 0 ? id : null);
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
  /** What this board's G-code files start with: the job, and the board when there are several. */
  const programName = () => [jobName(), activeBoard(store.getDocument())?.name].filter(Boolean).join(' ');
  const saveGcode = async (mode: 'perBit' | 'single', all = false) => {
    setGcodeMenu(false);
    const { doc, plan } = planNow();
    if (!plan) return;
    const files = all && doc.boards ? exportBoards(doc, jobName(), mode) : doc.sheets && doc.sheets.count > 1 ? exportSheets(doc, programName(), mode) : exportGcode(doc, plan, programName(), mode);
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
    let bits: Set<unknown>;
    if (doc.sheets && doc.sheets.count > 1) bits = new Set(doc.toolpaths.filter((t) => t.enabled).map((t) => t.toolId));
    else {
      const job = postJob(doc, plan, jobName());
      if (typeof job === 'string') return showError(job);
      bits = new Set(job.operations.map((o) => o.tool.number));
    }
    setSaveAll(false);
    if (bits.size > 1 || (doc.boards?.length ?? 0) > 1) setGcodeMenu(true);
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
      setJobPath(f.path);
      setSelection(new Set());
      closeStockSetup();
      setNestDraft(null);
      setBuild(null);
      setTimeout(() => view2d.current?.home(), 50);
    } catch (e) {
      showError(e instanceof Error ? e.message : String(e));
    }
  };
  const newJob = () => {
    if (!confirmDiscard()) return;
    store.replace(createDocument());
    setJobPath(null);
    setSelection(new Set());
    setNestDraft(null);
    const empty = emptyStock();
    setUntouchedStock(empty);
    setStockDraft(empty);
    setStockPick(null);
    setBitsDraft(null);
    setCamOpen(true);
    setBuild(null);
  };

  const home = () => (view === '2d' ? view2d.current?.home() : view3d.current?.home());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      // The job behind an open Fusion import must stay as it was read.
      if (fromFusion) return void (e.key === 'Escape' && setFromFusion(null));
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
      } else if (mod && key === 'a') {
        e.preventDefault();
        selectAll();
      } else if (!mod && e.key === 'Home') {
        e.preventDefault();
        home();
      } else if (!mod && e.key === 'Escape' && stockPick) {
        setStockPick(null);
      } else if (!mod && e.key === 'Escape' && nesting) {
        setNestDraft(null);
      } else if (!mod && e.key === 'Escape' && offsetOpen) {
        setOffsetOpen(false);
      } else if (!mod && e.key === 'Escape' && facePick) {
        setFacePick(null);
      } else if (!mod && e.key === 'Escape' && build) {
        setBuild(null);
      } else if (!mod && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        deleteSelection();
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
        { label: 'Import from Fusion…', onSelect: () => void importFusion() },
        { separator: true, label: '' },
        { label: 'Install Fusion add-in…', onSelect: () => void installAddin() },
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
      items: TOOLS.filter((t) => t.id !== 'select' && t.id !== 'ext' && t.id !== 'cut' && t.id !== 'carve' && t.id !== 'nest').map((t) => ({
        label: t.label,
        shortcut: t.key,
        checked: tool === t.id,
        disabled: !ENABLED_TOOLS.has(t.id),
        onSelect: () => pickTool(t.id),
      })),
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
        { label: 'Add stock…', disabled: !doc.stock, onSelect: addBoard },
        { label: 'Bits…', onSelect: openBits },
        { label: 'Nest…', checked: nesting, onSelect: () => (nesting ? setNestDraft(null) : openNest()) },
        { separator: true, label: '' },
        ...ALL_OPS.map((op) => ({ label: `${OP_NAMES[op]}…`, onSelect: () => newToolpath(op) })),
        { separator: true, label: '' },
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
      <MenuBar
        menus={menus}
        fileName={jobPath ? baseName(jobPath) : 'Untitled.billd'}
        dirty={store.isDirty()}
        units={doc.units}
        onUnits={(units) => store.dispatch({ type: 'setUnits', units })}
      />
      <Toolbar tool={nesting ? 'nest' : offsetOpen ? 'off' : build && !build.stepId ? (build.kind === 'extrude' ? 'ext' : build.kind) : tool} onTool={pickTool} view={view} camOpen={camOpen} onView={show} onToggleCam={() => setCamOpen((o) => !o)} />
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
                setTool('select');
                setBuild(null);
                setNestDraft(null);
                setOffsetOpen(true);
              }}
              onBuild={openBuild}
              boardLabels={
                stockDraft || bitsDraft || nesting || build
                  ? undefined
                  : { onOpen: (l) => openBoardSheet(l.board, l.sheet), move: (id, dx, dy, dropped) => moveBoardCommand(doc, id, dx, dy, dropped) }
              }
              toolpathItems={ALL_OPS.map((op) => ({ label: `${OP_NAMES[op]} toolpath…`, run: (picked) => newToolpath(op, picked) }))}
              picking={build !== null || nesting}
              onPickPoint={facePick ? (p) => pickFace(faceAt(doc, p, buildIndex)) : undefined}
              depth={shownDepth === 'off' ? null : { mode: shownDepth, levels: depthLevels, layers: depthPaint }}
              camOverlay={camOverlay}
              camPick={camPick}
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
          {view === '2d' && !offsetOpen && !build && !nesting && tool === 'select' && selectedCurves.size > 0 && (
            <SelectionBar doc={doc} selection={selectedCurves} count={selection.size} dispatch={store.dispatch} onError={showError} />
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
        <CamPanel
          doc={doc}
          plan={plan}
          open={camOpen}
          onToggle={() => setCamOpen((o) => !o)}
          onSetUpStock={openStockSetup}
          boards={boards}
          offBoards={offBoards}
          onOpenBoard={(id) => openBoardSheet(id, null)}
          onAddBoard={addBoard}
          onSplitSheets={splitSheets}
          onNewToolpath={newToolpath}
          expanded={openToolpath}
          onExpand={setOpenToolpath}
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
          nestSetup={
            nestDraft && nestParts && (
              <NestPanel doc={doc} parts={nestParts.parts} draft={nestDraft} state={nestState} onDraft={setNestDraft} onOK={applyLayout} onCancel={() => setNestDraft(null)} />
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
                boardName={addingBoard ? boardName ?? nextBoardName(doc) : openId ? boardName ?? activeBoard(doc)!.name : null}
                onBoardName={setBoardName}
                existing={!!doc.stock && !addingBoard && doc.boards?.length !== 1}
                onRemove={() => {
                  const err = store.dispatch(openId ? { type: 'removeBoard', id: openId } : { type: 'clearStock' });
                  if (err) showError(err);
                  else closeStockSetup();
                }}
                onCancel={closeStockSetup}
                onOK={() => {
                  const pushes = draft?.pushes ?? [];
                  if (typeof pushes === 'string') return showError(pushes);
                  const cmd: Command = addingBoard
                    ? { type: 'addBoard', stock: stockDraft, ...(boardName !== null ? { name: boardName } : {}) }
                    : { type: 'setStock', stock: stockDraft, ...(boardName !== null ? { boardName } : {}) };
                  const err = store.dispatch(pushes.length ? { type: 'batch', commands: [cmd, ...pushes] } : cmd);
                  if (err) return showError(err);
                  // Bits and numbers carry over to the next job.
                  saveMaterial(stockDraft.material);
                  closeStockSetup();
                  // Nothing drawn yet: show the whole board to draw on.
                  if (Object.keys(doc.sketch.curves).length === 0) setTimeout(() => view2d.current?.home(), 50);
                }}
              />
            )
          }
        />
      </div>
      {gcodeMenu && (
        <div className="modal-back" onClick={() => setGcodeMenu(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="gcode-title" onClick={(e) => e.stopPropagation()}>
            <div id="gcode-title" className="strong">
              Save G-code
            </div>
            {(doc.boards?.length ?? 0) > 1 ? (
              <div className="form-row board-name">
                <Seg
                  label="Stock to save"
                  value={saveAll ? 'all' : 'open'}
                  options={[
                    ['open', activeBoard(doc)!.name],
                    ['all', 'All stock'],
                  ]}
                  onChange={(v) => setSaveAll(v === 'all')}
                />
              </div>
            ) : (
              <p>This job uses more than one bit.</p>
            )}
            <div className="modal-foot gap">
              <button className="btn" onClick={() => setGcodeMenu(false)}>
                Cancel
              </button>
              <button className="btn" onClick={() => void saveGcode('single', saveAll)}>
                One file, tool changes
              </button>
              <button className="btn pri" autoFocus onClick={() => void saveGcode('perBit', saveAll)}>
                One file per bit
              </button>
            </div>
          </div>
        </div>
      )}
      {fromFusion && <FusionDialog doc={doc} from={fromFusion} stock={doc.stock ?? emptyStock()} onAdd={addFromFusion} onCancel={() => setFromFusion(null)} />}
      {addinAt && (
        <div className="modal-back" onClick={() => setAddinAt(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="addin-title" onClick={(e) => e.stopPropagation()}>
            <div id="addin-title" className="strong">
              Fusion add-in installed
            </div>
            <p>Restart Fusion. The button is under Utilities, Add-Ins: Send to BilldCAM.</p>
            <p className="muted path">{addinAt}</p>
            <div className="modal-foot">
              <button className="btn pri" autoFocus onClick={() => setAddinAt(null)}>
                OK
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
