import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { applyCommand, type Command } from '../core/commands';
import { profilesFromSelection, selectionFromProfiles, toolpathShapes } from '../core/picks';
import { buildModel, depthLayers, faceAt, flipModel, sideEdges, standsOn, stepFace, topView } from '../core/solid';
import type { BilldDocument, Level, OpKind, Side, StepKind, TextSpec, Toolpath } from '../core/model';
import type { DepthMode } from '../views/depthColors';
import { BuildBar, type BuildHandle, type BuildState, type BuildTarget, type FaceSlot } from './BuildBar';
import { boxSpot, ShapeArrow } from './ShapeArrow';
import { screenToWorld, worldToScreen, type Camera2D, type Size } from '../views/camera2d';
import { DepthControl } from './DepthControl';
import { findAreas, isSplit, loopTable, shapePicker } from '../core/areas';
import { connectedChain, findLoops, loopsOf, loopsWithin, pointInPolygon, wholeShapes, type Region } from '../core/regions';
import { boundsOf, curvesInBox, pickableCurves, visibleCurves, type ResolvedCurve } from '../core/sketchQuery';
import { AREA } from '../views/SketchView2D';
import { DEFAULT_OPTIONS, isDrawTool, type ToolId, type ToolOptions } from '../views/tools';
import { ModelView3D, type Projection, type View3DHandle } from '../views/ModelView3D';
import { SketchView2D, type ViewHandle } from '../views/SketchView2D';
import { bitFor, isReliefOp, leaderOf } from '../core/camCommands';
import { ALL_OPS, CARVE_OPS, CamPanel, OP_NAMES } from './CamPanel';
import { Icon } from './icons';
import { ParameterTable } from './ParameterTable';
import { PatternBar, type PickedCenter } from './PatternBar';
import { copyOf, keysWithCopies } from '../core/patterns';
import { LeftPanel } from './LeftPanel';
import { IMPORT_ACCEPT, importCommand, importedMessage } from './importFile';
import { SketchMarks } from './SketchMarks';
import { ConstrainBar, CornerBar } from './SketchToolBars';
import { useSketchTools } from './useSketchTools';
import { OffsetBar, type Side as OffsetSide } from './OffsetBar';
import { TracePanel, type TraceBrush } from './TracePanel';
import { isPicture, PICTURE_ACCEPT, useTrace } from './useTrace';
import { distToCurve, resolveCurve } from '../core/sketchQuery';
import { formatLength } from '../core/units';
import { boxOf, distToSegment, type Box, type Vec } from '../core/geometry';
import { SelectionBar, sizeFieldsOf, typeSize } from './SelectionBar';
import { selectionSize } from '../core/shapeSize';
import { TextPanel } from './TextPanel';
import { editText, newText, rememberText, type SetText, type TextDraft } from './textDraft';
import { loopsInText, textOf } from '../core/textCommands';
import { CloseBar } from './CloseBar';
import { NodeBar } from './NodeBar';
import { chainsOf, curvesAtPoints, openShapeCount } from '../core/nodes';
import type { AddCurves } from '../core/sketchCommands';
import { MenuBar, type Menu, type MenuItem } from './MenuBar';
import { GROUPS, TOOLS, Toolbar, toolShown, type ViewMode } from './Toolbar';
import { StockBar } from './StockBar';
import { useDocument, useStore } from './useStore';
import type { Stock, XYZero } from '../core/model';
import { FILE_EXTENSION, parseDocument, serializeDocument } from '../core/file';
import { depthsForShapes, inlayShapes, type CamPlan } from '../cam/plan';
import { plugArt } from '../cam/inlayPlan';
import { plugBoard, workBoard } from '../core/inlayCommands';
import { camModel } from '../cam/recognize';
import { boardSpan, defaultStockSize, jobBounds, modelHeight, resolveStock, stockRect, type StockBox } from '../cam/stock';
import { jobMaterial, keepBit, materialFrom, type BitLibrary } from '../cam/bitLibrary';
import { loadLibrary, loadMachine, saveEndAt, saveTravel, saveLibrary, saveMachine } from './library';
import { SectionsContext, labelsOf, loadSections, machineFor, saveSections, sectionsUsed, startToolpath, withNeeds, type SectionId, type Sections } from './sections';
import { openReport, setReportContext } from './report';
import { SettingsScreen } from './SettingsScreen';
import { loadSettings, saveSettings } from './settings';
import { BitLibraryScreen } from './BitLibraryScreen';
import { BoxNamesContext, redBoxNear, stopAtRedBox, useLengthText, type BoxNames } from './fields';
import { variableLookup } from '../core/variables';
import { postJobs } from '../cam/export';
import type { FileMode } from '../cam/post';
import { layoutTiles } from '../cam/tiles';
import { allToolpaths } from '../core/setups';
import { followSides } from '../core/followSides';
import { nearestSide, newSide } from '../core/sides';
import { activeBoard, nextBoardName, nextSideName, setupOf, withNewBoard } from '../core/boardCommands';
import { boardBoxes, boardsOfShapes, makeRoom, modelOnBoard, moveBoardCommand, nextBoardSpot, partsOffBoards, settleHoles, splitCommand } from '../cam/boards';
import { rekeyHoles } from '../cam/sheets';
import { findParts, partsToNest, nestCommand, nestInput, partLines, pitchFor, placementMove } from '../nest/parts';
import { apply } from '../core/editCommands';
import { NestPanel, TURN_ANGLES, draftBox as nestBox, type NestDraft } from './NestPanel';
import { InlayPanel, inlayCommand, newInlay, type InlayDraft } from './InlayPanel';
import { usePlan } from './usePlan';
import { useNest } from './useNest';
import { Seg } from './fields';
import { fromZero, simFaces, simulateJobWith, type Simulated } from '../cam/simulateJob';
import { pinCentres, turnMoves, zeroOnBoard } from '../cam/turn';
import { loadStl, simulateInBackground } from '../cam/relief/runner';
import { cellFor } from '../cam/relief/rough';
import type { Mesh } from '../cam/relief/drop';
import { ImportStl } from './ImportStl';
import { ReliefList } from './ReliefList';
import { SimScreen, hitText, type SimJob } from './SimScreen';
import { MM_PER_INCH } from '../core/units';
import { StockPanel, withSize, zeroName, type StockPick } from './StockPanel';
import { boxSnaps, zeroMarks, type BoardLabel, type CamOverlay, type CamPick, type SheetBox } from '../views/camOverlay';
import type { Cam3D } from '../views/ModelView3D';
import { askSavePath, baseName, closeWindow, installFusionAddin, onWindowClose, openBytes, openFile, saveFiles, saveTo, sentFile } from './platform';
import { FusionDialog } from './FusionDialog';
import { AiDialog } from './AiDialog';
import { useAi } from './useAi';
import { PARTS_EXTENSION, parseParts, type FusionFile } from '../fusion/read';
import { readImport } from '../fusion/place';
import { createDocument } from '../core/model';
import { parseRecovery, recoveredPath, recoveryPath, unreadInRecovery } from '../core/recovery';
import type { Autosaver, LeftCopy } from './autosave';
import { RecoveryDialog } from './RecoveryDialog';
import { copyPath, unreadSettings } from '../core/unread';

declare const __APP_VERSION__: string;
/** Which joined test build this is: they share one version number. */
const TEST_BUILD = 'Test build 12';

/**
 * Stock setup with nothing to go by: the sizes are empty, for the user to enter. The
 * board's front left corner sits at 0,0, where X/Y zero starts too.
 */
function emptyStock(library: BitLibrary): Stock {
  return {
    size: { kind: 'box', minX: 0, minY: 0, maxX: NaN, maxY: NaN },
    thickness: { kind: 'custom', t: NaN },
    modelAt: 'top',
    zZero: 'top',
    xyZero: { kind: 'anchor', fx: 0, fy: 0 },
    safeZ: 0.2 * MM_PER_INCH,
    material: materialFrom(library, library.materials[0]!.id)!,
  };
}

/** A shape pick for a toolpath not made yet: `new:` and its kind. */
const NEW_PICK = 'new:';

export function App({ autosave }: { autosave: Autosaver }) {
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
  const [fusionFile, setFusionFile] = useState<FusionFile | null>(null);
  const fromFusion = useMemo(() => fusionFile && readImport(fusionFile, doc), [fusionFile, doc]);
  /** Where the Fusion add-in was just installed. */
  const [addinAt, setAddinAt] = useState<string | null>(null);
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
  /** Where on a shape a drag goes by; the middle until another spot is picked. */
  const [dragFrom, setDragFrom] = useState({ fx: 0.5, fy: 0.5 });
  /** Width and height of the selection change together. */
  const [lockSize, setLockSize] = useState(false);
  const [ghost, setGhost] = useState<AddCurves | null>(null);
  /** The text being typed, in the text panel. */
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const offsetDistance = useLengthText(doc.units, '', variableLookup(doc.variables));
  const [offsetSide, setOffsetSide] = useState<OffsetSide>('out');
  const [build, setBuild] = useState<BuildTarget | null>(null);
  const [buildPreview, setBuildPreview] = useState<Command | null>(null);
  /** What the build bar holds, for the arrow on the shape; and the way to change it from there. */
  const [buildState, setBuildState] = useState<BuildState | null>(null);
  const buildBar = useRef<BuildHandle>(null);
  /** The pattern bar: a new pattern (id null) or one being changed. */
  const [pattern, setPattern] = useState<{ id: string | null } | null>(null);
  const [patternCmd, setPatternCmd] = useState<Command | null>(null);
  const [centerPick, setCenterPick] = useState(false);
  const [pickedCenter, setPickedCenter] = useState<PickedCenter | null>(null);
  const [tableOpen, setTableOpen] = useState(false);
  const [depthMode, setDepthMode] = useState<DepthMode>(() => loadSettings().depth);
  /** The build bar box waiting for a face click, and the last face clicked. */
  const [facePick, setFacePick] = useState<FaceSlot | null>(null);
  const [pickedFace, setPickedFace] = useState<{ slot: FaceSlot; level: Level; n: number } | null>(null);
  /** The selection set when a step was opened for editing; while it is unchanged the step keeps its own picks. */
  const editSelection = useRef<ReadonlySet<string> | null>(null);
  const view2d = useRef<ViewHandle>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const pictureInput = useRef<HTMLInputElement>(null);
  const view3d = useRef<View3DHandle>(null);
  /** The user's bits and their numbers, kept on this computer. */
  const [library, setLibrary] = useState(loadLibrary);
  /** What is set in the Settings window, kept on this computer. */
  const [settings, setSettings] = useState(loadSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** The switches in Settings, and what there is to use: what is switched on and what the job already has. */
  const [switched, setSwitched] = useState(loadSections);
  const used = useMemo(() => sectionsUsed(doc), [doc]);
  const sections = useMemo(() => withNeeds([...switched, ...used]), [switched, used]);
  // CAM view state: the stock setup being edited, what it is picking, the picked row, the simulation.
  const [stockDraft, setStockDraft] = useState<Stock | null>(null);
  /** How stock setup opened: with what stock, for which board, and from which view. */
  const setupFrom = useRef<{ stock: Stock; board: string | null; view: ViewMode } | null>(null);
  const [stockPick, setStockPick] = useState<StockPick | null>(null);
  const [pickedRow, setPickedRowOnly] = useState<string | null>(null);
  /** Bill (12-30): more toolpath rows picked with Ctrl or Shift, after pickedRow. */
  const [morePicked, setMorePicked] = useState<readonly string[]>([]);
  const setPickedRow = useCallback((k: string | null | ((was: string | null) => string | null)) => {
    setPickedRowOnly(k);
    setMorePicked([]);
  }, []);
  /** Ctrl or Shift on a row: add it to those picked, or take it out. */
  const pickMore = (key: string) => {
    rowPickedLast.current = true;
    if (pickedRow === null) return setPickedRowOnly(key);
    if (key === pickedRow) {
      setPickedRowOnly(morePicked[0] ?? null);
      return setMorePicked(morePicked.slice(1));
    }
    setMorePicked(morePicked.includes(key) ? morePicked.filter((k) => k !== key) : [...morePicked, key]);
  };
  /** The toolpath list was clicked after the drawing: Delete is for the toolpath. */
  const rowPickedLast = useRef(false);
  /** The face of a two-sided job the CAM panel lists, and the face the step being built is cut from. */
  const [camSideTab, setCamSide] = useState<Side>('top');
  const [buildSide, setBuildSide] = useState<Side>('top');
  const camSide: Side = doc.stock?.twoSided ? camSideTab : 'top';
  /** Depths are shown, and faces picked, on this face. */
  const depthSide = build ? buildSide : camSide;
  /** The hand-made toolpath whose shapes are being clicked. */
  const [tpShapePick, setTpShapePick] = useState<string | null>(null);
  /** Smart suggestions, only while asked for (Bill 12-21): their lines stay off the drawing until then. */
  const [suggesting, setSuggesting] = useState(false);
  /** The toolpath whose cut depth comes from the next face clicked. */
  const [depthPick, setDepthPick] = useState<string | null>(null);
  /** The toolpath whose tab spots are being clicked in the drawing. */
  const [tabPick, setTabPick] = useState<string | null>(null);
  /** The toolpath whose settings are open in the CAM panel. */
  const [openToolpath, setOpenToolpath] = useState<string | null>(null);
  /** Bill (12-30): how the open toolpath and those following it were when its settings opened, for Cancel. Empty: it was new. */
  const editStart = useRef<{ id: string; toolpaths: readonly Toolpath[]; sketch: BilldDocument['sketch']; stock: BilldDocument['stock'] } | null>(null);
  /** A toolpath just made, so Cancel takes it away. */
  const freshToolpath = useRef<string | null>(null);
  useEffect(() => {
    if (openToolpath === null) {
      editStart.current = null;
      return;
    }
    if (editStart.current?.id === openToolpath) return;
    const { toolpaths, sketch, stock } = store.getDocument();
    const mine = toolpaths.filter((t) => t.id === openToolpath || leaderOf(t) === openToolpath);
    editStart.current = { id: openToolpath, toolpaths: freshToolpath.current === openToolpath ? [] : mine, sketch, stock };
    freshToolpath.current = null;
  }, [openToolpath, store]);
  const endEdit = (keep: boolean) => {
    const start = editStart.current;
    setTpShapePick(null);
    setDepthPick(null);
    setTabPick(null);
    setOpenToolpath(null);
    if (keep || !start) return;
    const now = store.getDocument();
    // The drawing or its board moved meanwhile: what the toolpath cuts and its tab spots went along, so they stay.
    const moved = now.sketch !== start.sketch || now.stock !== start.stock;
    const back = !moved
      ? start.toolpaths
      : start.toolpaths.map((t) => {
          const at = now.toolpaths.find((x) => x.id === t.id);
          if (!at) return t;
          const { shapes: _s, tabPoints: _t, ...rest } = t;
          void [_s, _t];
          return { ...rest, key: at.key, ...(at.shapes ? { shapes: at.shapes } : {}), ...(at.tabPoints ? { tabPoints: at.tabPoints } : {}) };
        });
    const err = store.dispatch({ type: 'restoreToolpath', id: start.id, toolpaths: back });
    if (err) showError(err);
    else if (!start.toolpaths.length) setPickedRow(null);
  };
  /** The bit library screen, and the toolpath it is picking a bit for. */
  const [bitsOpen, setBitsOpen] = useState<{ toolpath: string | null } | null>(null);
  /** The finished cut shown in the 3D view, with the simulator switched off. */
  const [sim, setSim] = useState<Simulated | null>(null);
  /** The simulator's own screen, when open. */
  const [simScreen, setSimScreen] = useState<{ job: SimJob | string; openFirst: boolean } | null>(null);
  /** Nest settings while the panel is open. The last ones used come back next time. */
  const [nestDraft, setNestDraft] = useState<NestDraft | null>(null);
  /** The last inlay's settings start the next one. */
  const lastInlay = useRef<Pick<InlayDraft, 'kind' | 'pocketDepth' | 'glueGap' | 'sawGap' | 'clearance'> | null>(null);
  const lastNest = useRef<Pick<NestDraft, 'gap' | 'edge' | 'turns'> | null>(null);
  /** Inlay settings while their panel is open, and whether its shapes are being clicked. */
  const [inlayDraft, setInlayDraft] = useState<InlayDraft | null>(null);
  const [inlayPick, setInlayPick] = useState(false);
  /** The simulation being worked out, and what the last one found wrong. */
  const [simBusy, setSimBusy] = useState(false);
  const [simProblems, setSimProblems] = useState<readonly string[]>([]);
  const simRun = useRef(0);
  /** The STL file being read or waiting in the import window, and the 3D model picked. */
  const [stl, setStl] = useState<{ name: string; read: { mesh: Mesh; notes: readonly string[] } | null } | null>(null);
  const [pickedRelief, setPickedRelief] = useState<string | null>(null);
  const [gcodeMenu, setGcodeMenu] = useState(false);
  /** Save G-code for the open board only, or for every board. */
  const [saveAll, setSaveAll] = useState(false);
  const [savePicked, setSavePicked] = useState(false);
  /** Stock setup is for a new board, not the open one. */
  const [adding, setAddingBoard] = useState(false);
  // Undo can take the only stock away meanwhile; then the one being set up is the first.
  const addingBoard = adding && doc.stock !== null;
  /** The board name being typed in stock setup; null while it is unchanged. */
  const [boardName, setBoardName] = useState<string | null>(null);
  const [pickedMachine, setMachine] = useState(loadMachine);
  const machine = useMemo(() => machineFor(pickedMachine, sections), [pickedMachine, sections]);
  /** Where the job was last saved or opened from. */
  const [jobPath, setJobPath] = useState<string | null>(null);
  /** Where Save suggests putting a recovered job, or one opened as a copy. It is never written without asking. */
  const [suggestedPath, setSuggestedPath] = useState<string | null>(null);
  /** The window was asked to close with unsaved work. */
  const [closing, setClosing] = useState(false);
  /** Counts jobs opened, so the CAM panel starts afresh with each. */
  const [jobCount, setJobCount] = useState(0);
  /** Work left behind by a crash, waiting for an answer. */
  const [leftCopies, setLeftCopies] = useState<readonly LeftCopy[]>([]);
  /** A job with settings this version can't read, waiting for an answer. `suggested` is where Save would put it. */
  const [partJob, setPartJob] = useState<{ doc: BilldDocument; name: string; suggested: string; unread: string[] } | null>(null);

  const [aiOpen, setAiOpen] = useState(false);
  const ai = useAi({
    store,
    jobCount,
    blocked: () => (stockDraft ? 'Stock setup is open in BilldCAM. Ask the user to finish with it first' : simScreen || settingsOpen || bitsOpen || stl || fusionFile || partJob || closing || gcodeMenu || leftCopies.length ? 'A dialog is open in BilldCAM. Ask the user to finish with it first' : null),
    view: () => view2d.current,
    onMessage: setToast,
  });
  // Switched off in Settings: hang up too, not just hide the way in.
  useEffect(() => {
    if (!sections.has('ai')) ai.turn(false);
  }, [sections, ai.on, ai.busy]);

  const show = (v: ViewMode) => {
    setView(v);
    if (v === '3d') setSeen3d(true);
  };
  // Selection is view state. Drop anything that was deleted, hidden or locked.
  const pickable = useMemo(() => pickableCurves(doc), [doc]);
  const loops = useMemo(() => findLoops(doc), [doc]);
  const areas = useMemo(() => findAreas(doc), [doc]);
  const editingStep = build?.stepId ? doc.steps.find((s) => s.id === build.stepId) : undefined;
  // A step being edited may stand on an area that lines drawn since have split; keep showing that area as it was picked.
  const regions = useMemo(() => {
    const known = new Set(areas.map((r) => r.key));
    const table = loopTable(doc);
    const extra: Region[] = [];
    for (const p of editingStep?.profiles ?? []) {
      const outer = p.kind === 'area' && !known.has(p.key) ? table.get(p.key) : undefined;
      if (outer && p.kind === 'area') extra.push({ key: p.key, outer, holes: p.holes.flatMap((h) => table.get(h) ?? []) });
    }
    return extra.length > 0 ? [...areas, ...extra] : areas;
  }, [doc, areas, editingStep]);
  const selection = useMemo(() => {
    const ok = new Set(pickable.map((c) => c.id));
    for (const r of regions) if (r.outer.curveIds.every((id) => ok.has(id))) ok.add(AREA + r.key);
    const kept = [...rawSelection].filter((id) => ok.has(id));
    return kept.length === rawSelection.size ? rawSelection : new Set(kept);
  }, [rawSelection, pickable, regions]);
  // Curves the selection stands for: picked curves plus the outlines of picked areas.
  // An area that crossing lines bound stands for none: the lines run on past it.
  const selectedCurves = useMemo(() => {
    const ids = new Set<string>();
    const byKey = new Map(regions.map((r) => [r.key, r]));
    for (const id of selection) {
      if (!id.startsWith(AREA)) ids.add(id);
      else if (!isSplit(id)) for (const c of byKey.get(id.slice(AREA.length))?.outer.curveIds ?? []) ids.add(c);
    }
    return ids;
  }, [selection, regions]);
  const splitPicks = useMemo(() => regions.filter((r) => isSplit(r.key) && selection.has(AREA + r.key)), [regions, selection]);
  const splitKeys = useMemo(() => splitPicks.map((r) => r.key), [splitPicks]);

  const pickedTexts = useMemo(() => doc.texts.filter((t) => t.curves.some((id) => selectedCurves.has(id))), [doc.texts, selectedCurves]);
  /** What the selection bar counts: text is one thing, however many letters. */
  const pickedCount = useMemo(() => {
    const inText = new Set(pickedTexts.flatMap((t) => t.curves));
    return pickedTexts.length + [...selection].filter((id) => !inText.has(id)).length;
  }, [pickedTexts, selection]);
  // While text is being changed, the drawing leaves out the old letters: the new ones show in their place.
  const viewDoc = useMemo(() => {
    const old = textDraft?.id ? doc.texts.find((t) => t.id === textDraft.id) : undefined;
    if (!old) return doc;
    const layer = doc.sketch.curves[old.curves[0]!]!.layerId;
    const r = applyCommand({ ...doc, activeLayerId: layer }, { type: 'deleteCurves', ids: old.curves });
    return r.ok ? r.doc : doc;
  }, [doc, textDraft?.id]);
  // Undone or deleted while open.
  useEffect(() => {
    if (textDraft?.id && !doc.texts.some((t) => t.id === textDraft.id)) setTextDraft(null);
  }, [doc.texts, textDraft?.id]);
  // Say so when a change to the letters means the wording can't be edited any more.
  const lastTexts = useRef(doc.texts);
  useEffect(() => {
    const now = new Set(doc.texts.map((t) => t.id));
    const lost = lastTexts.current.some((t) => !now.has(t.id) && t.curves.some((id) => doc.sketch.curves[id]));
    lastTexts.current = doc.texts;
    if (lost) setToast('Text is now plain shapes');
  }, [doc]);

  const openCount = useMemo(() => openShapeCount(doc, selectedCurves), [doc, selectedCurves]);
  const pickableIds = useMemo(() => pickable.map((c) => c.id), [pickable]);
  // Nodes that are still there, on the shapes being edited.
  const nodes = useMemo(() => {
    if (!nodesOn) return new Set<string>();
    const edited = chainsOf(doc, selectedCurves);
    const at = curvesAtPoints(doc.sketch);
    return new Set([...rawNodes].filter((id) => at.get(id)?.some((c) => edited.has(c.id))));
  }, [nodesOn, rawNodes, doc, selectedCurves]);

  const showError = useCallback((message: string) => setToast(message), []);
  useEffect(() => {
    document.addEventListener('click', stopAtRedBox, true);
    return () => document.removeEventListener('click', stopAtRedBox, true);
  }, []);
  const tools = useSketchTools({ doc, store, regions, onMessage: showError });

  // The model, and the model with the step being built or the corners being tried, shown in both views until OK.
  const model = useMemo(() => buildModel(doc), [doc]);
  const patternResult = useMemo(() => (patternCmd ? applyCommand(doc, patternCmd) : null), [doc, patternCmd]);
  const previewDoc = useMemo(() => {
    if (patternResult?.ok) return patternResult.doc;
    if (!buildPreview) return tools.preview;
    const r = applyCommand(doc, buildPreview);
    return r.ok ? r.doc : null;
  }, [doc, buildPreview, patternResult, tools.preview]);
  const patternPreview = useMemo(() => {
    if (!patternResult?.ok) return null;
    const next = patternResult.doc;
    const id = pattern?.id ?? next.patterns[next.patterns.length - 1]?.id;
    return { doc: next, dashed: new Set(Object.keys(next.sketch.curves).filter((c) => copyOf(c)?.pattern === id)) };
  }, [patternResult, pattern]);
  const shownModel = useMemo(() => (previewDoc ? buildModel(previewDoc) : model), [previewDoc, model]);
  /** The step being built, with where it starts and ends. */
  const previewStep = useMemo(() => {
    if (!previewDoc || !buildPreview) return null;
    const id = buildPreview.type === 'updateStep' ? buildPreview.id : previewDoc.steps[previewDoc.steps.length - 1]?.id;
    const step = previewDoc.steps.find((s) => s.id === id);
    const result = shownModel.steps.find((r) => r.id === id);
    return step && result ? { step, result } : null;
  }, [previewDoc, buildPreview, shownModel]);
  const previewError = previewStep?.result.error ?? null;
  // CAM: worked out from the document (a frame late, so editing stays smooth).
  const camDoc = useDeferredValue(doc);
  const { planner, state: planning } = usePlan(store, doc);
  const { plan } = planning;
  /**
   * The document and its plan right now. The plan on screen may still be behind the last edit; G-code must never be.
   * `early`: only the stock and what there is to cut are needed, which come before the toolpaths.
   */
  const planNow = async (early = false): Promise<{ doc: BilldDocument; plan: CamPlan | null }> => {
    for (;;) {
      const now = store.getDocument();
      planner.want(now, store.opened);
      const plan = await planner.current(early);
      if (store.getDocument() === now) return { doc: now, plan };
    }
  };
  /** Clicks on shapes, one after the other: each needs what the one before left. */
  const picks = useRef(Promise.resolve());
  const pickInTurn = (go: () => Promise<void>) => {
    picks.current = picks.current.then(go).catch((e) => showError(String(e)));
  };
  /** The job as it would be with the stock setup being edited, and the boards pushed aside to make room for it. */
  const draft = useMemo(() => {
    if (!stockDraft) return null;
    const raw: BilldDocument = addingBoard ? withNewBoard(doc, stockDraft, stockDraft.size.kind === 'side' ? nextSideName(doc, stockDraft.size.edge) : nextBoardName(doc)) : { ...doc, stock: stockDraft, sheets: doc.boards && doc.sheets ? { ...doc.sheets, active: 0 } : undefined };
    const put = stockDraft.size.kind === 'side' ? followSides(raw) : raw;
    const open = activeBoard(put);
    const span = open && boardSpan(put, open);
    // Before the change, a new board has no size yet.
    const before = addingBoard ? withNewBoard(doc, { ...stockDraft, size: emptyStock(library).size }, nextBoardName(doc)) : doc;
    const pushes = span && typeof span !== 'string' ? makeRoom(before, span) : [];
    if (typeof pushes === 'string' || !pushes.length) return { doc: put, pushes };
    const r = applyCommand(put, { type: 'batch', commands: pushes });
    return { doc: r.ok ? r.doc : put, pushes };
  }, [stockDraft, addingBoard, doc, library]);
  /** A part being stood on its side shows in both views before OK. */
  const sideDraft = stockDraft?.size.kind === 'side' && draft ? draft.doc : null;
  const sideModel = useMemo(() => (sideDraft ? buildModel(sideDraft) : null), [sideDraft]);
  /** What new stock is called until the user types a name. */
  const newName = stockDraft?.size.kind === 'side' ? nextSideName(doc, stockDraft.size.edge) : nextBoardName(doc);
  const draftModel = useMemo(() => (draft ? modelOnBoard(draft.doc, camModel(draft.doc)) : null), [draft]);
  const draftBox = useMemo(() => (draft && draftModel ? resolveStock(draft.doc, draftModel) : null), [draft, draftModel]);
  /** The job as it would be with the inlay being set up, or why it can't be. */
  const inlayJob = useMemo(() => {
    if (!inlayDraft) return null;
    if (inlayDraft.shapes.length === 0 || !Number.isFinite(inlayDraft.thickness)) return { doc, id: null, error: null };
    const on = doc.boards ? [...boardsOfShapes(doc, inlayDraft.shapes)] : [];
    const here = inlayDraft.id === null ? activeBoard(doc) : workBoard(doc, inlayDraft.id);
    if (on.length > 1 || (on[0] && here && on[0] !== here.id)) return { doc, id: null, error: 'Those shapes are on different stock' };
    const r = applyCommand(doc, inlayCommand(inlayDraft));
    return r.ok ? { doc: r.doc, id: inlayDraft.id ?? r.doc.inlays![r.doc.inlays!.length - 1]!.id, error: null } : { doc, id: null, error: r.error };
  }, [inlayDraft, doc]);
  // Whether both halves can be cut takes a moment, so it follows behind.
  const [inlayWarning, setInlayWarning] = useState<string | null>(null);
  useEffect(() => {
    if (!inlayJob?.id) return setInlayWarning(null);
    let on = true;
    void planner.inlay(inlayJob.doc, inlayJob.id).then((r) => on && setInlayWarning(r ?? null));
    return () => {
      on = false;
    };
  }, [planner, inlayJob]);
  const inlayPlug = useMemo(() => {
    const board = inlayJob?.id ? plugBoard(inlayJob.doc, inlayJob.id) : undefined;
    const r = board && inlayJob ? stockRect(inlayJob.doc, setupOf(inlayJob.doc, board).stock) : null;
    return r && typeof r !== 'string' ? { w: r.maxX - r.minX, l: r.maxY - r.minY } : null;
  }, [inlayJob]);
  // Bring the plug's stock into view when it first appears.
  const plugShown = inlayDraft?.id === null && inlayPlug !== null;
  useEffect(() => {
    const b = plugShown && inlayJob ? jobBounds(inlayJob.doc) : null;
    if (b) view2d.current?.fit(b.minX, b.minY, b.maxX, b.maxY);
    // Only when it appears, so panning isn't undone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plugShown]);
  /** Every board of the job as shown now, with its stock worked out. */
  const boards = useMemo(() => {
    const d = draft?.doc ?? inlayJob?.doc ?? camDoc;
    return d.boards ? boardBoxes(d, camModel(d)) : [];
  }, [draft, inlayJob, camDoc]);
  const offBoards = useMemo(() => partsOffBoards(camDoc, camModel(camDoc)), [camDoc]);
  // Another board opened (from the list, the canvas, or by undo): what was open for the last one closes.
  const openId = activeBoard(doc)?.id ?? null;
  const lastOpen = useRef(openId);
  useEffect(() => {
    if (lastOpen.current === openId) return;
    lastOpen.current = openId;
    // Unless it is stock setup itself that went to the other board.
    if (setupFrom.current?.board !== openId) closeStockSetup();
    closeBars();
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
  useEffect(() => {
    setSim(null);
    setSimBusy(false);
    setSimProblems([]);
    simRun.current++;
  }, [doc]);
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
  /** How a job longer than the machine is split, or why it can't be. */
  const tiles = useMemo(() => (plan ? layoutTiles(doc, plan) : null), [doc, plan]);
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
    const shown = draft?.doc ?? inlayJob?.doc ?? doc;
    const art = plugArt(shown);
    for (const board of shown.boards ?? []) {
      const setup = setupOf(shown, board);
      const r = stockRect(shown, setup.stock);
      if (typeof r === 'string') continue;
      label(board.id, board.setup === null && boardName !== null ? boardName : board.name, r, setup.sheets, board.setup === null);
      if (board.setup) for (let k = 0; k < (setup.sheets?.count ?? 1); k++) sheets.push({ ...r, minX: r.minX + k * (setup.sheets?.pitch ?? 0), maxX: r.maxX + k * (setup.sheets?.pitch ?? 0), name: '', board: board.id });
    }
    if (!outline && !plan) return sheets.length ? { stock: null, zero: null, paths: [], sheets, labels, art } : null;
    // Everything is drawn as seen from the top, so the bottom's toolpaths are turned back.
    const paths = stockDraft || inlayDraft || !plan
      ? []
      : [...plan.rows, ...(suggesting ? plan.proposals : [])]
          .filter((r) => (!r.toolpath || r.toolpath.enabled) && (!plan.two || r.side === camSide || r.spec.key === pickedRow))
          // 3D toolpaths cover the whole model with lines, so they show only while picked.
          .filter((r) => !r.spec.carve || r.spec.key === pickedRow)
          .map((r) => ({ moves: r.side === 'bottom' && plan.two ? turnMoves(r.moves, plan.two.turn) : r.moves, on: r.spec.key === pickedRow }));
    // Where the machine's zero is on the board: for the face listed, or the first one during setup.
    const two = stockDraft ? stockDraft.twoSided : plan?.two ? doc.stock?.twoSided : undefined;
    // During setup they show even where they can't stay, so it's plain which way to move them.
    const rect = stockDraft ? stockRect(doc, stockDraft) : box;
    const split = stockDraft || !tiles || typeof tiles === 'string' ? null : tiles;
    const pins = two?.pins && rect && typeof rect !== 'string' ? { at: pinCentres(stockDraft ?? doc.stock!, rect), diameter: two.pins.diameter } : split?.pins ? { at: split.pins.pairs.flat(), diameter: split.pins.diameter } : undefined;
    // The plan's stock has the top's zero; work from the one the user set.
    const set = !two || stockDraft ? box : resolveStock(doc, modelOnBoard(doc, camModel(doc)));
    const on = box && two && set && typeof set !== 'string' ? zeroOnBoard(stockDraft ?? doc.stock!, set, stockDraft ? two.first : camSide) : null;
    const zero = on?.at ?? box?.zero;
    const mirrored = on?.turned?.axis ?? null;
    // While setting up stock from a shape, that shape shows as picked.
    const size = stockDraft?.size;
    const table = loopTable(doc);
    const idsOf = (keys: readonly string[]) => keys.flatMap((k) => (isSplit(k) ? [] : table.get(k)?.curveIds ?? []));
    // The shapes a hand-made toolpath cuts show as picked while it is picked in the list.
    const tp = stockDraft ? undefined : doc.toolpaths.find((t) => t.shapes && (t.key === pickedRow || t.id === tpShapePick));
    // An inlay's too, on the stock it is set into.
    const half = stockDraft || activeBoard(doc)?.inlay ? undefined : doc.toolpaths.find((t) => t.key === pickedRow);
    const picked = inlayDraft?.shapes ?? tp?.shapes ?? (half && inlayShapes(doc, half)) ?? [];
    const shapes = size?.kind === 'shape' ? [size.key] : keysWithCopies(doc, picked);
    const outlines = shapes.filter(isSplit).flatMap((k) => {
      const l = table.get(k);
      return l ? [l.polygon] : [];
    });
    return { stock: outline, zero: zero ? [zero.x, zero.y] : null, mirrored, pins, seams: split ? { axis: split.axis, at: split.seams } : undefined, paths, shapeIds: idsOf(shapes), outlines, sheets, labels, art };
  }, [nestOverlay, doc, draft, inlayDraft, inlayJob, openId, boardName, stockDraft, draftBox, plan, tiles, pickedRow, tpShapePick, camSide, suggesting]);
  const cam3d = useMemo((): Cam3D | null => {
    if (!camOverlay) return null;
    if (stockDraft) {
      const box = typeof draftBox === 'string' ? null : draftBox;
      const side = stockDraft.twoSided?.first ?? 'top';
      const others = boards.flatMap((b) => (b.board.setup && typeof b.stock !== 'string' ? [b.stock] : []));
      // Without a thickness yet, its outline lies on the sketch.
      const stock = box ?? (camOverlay.stock && { ...camOverlay.stock, bottom: 0, top: 0 });
      return { stock, others, paths: [], sim: null, setup: box ? zeroMarks(stockDraft, box, side) : { zero: null, spots: [] } };
    }
    const box = plan && typeof plan.stock !== 'string' ? plan.stock : null;
    const others = boards.flatMap((b) => (b.board.setup && typeof b.stock !== 'string' ? [b.stock] : []));
    // 3D has room for both faces' toolpaths.
    const turn = plan?.two?.turn;
    const all = !plan ? [] : [...plan.rows, ...(suggesting ? plan.proposals : [])].filter((r) => !r.toolpath || r.toolpath.enabled);
    return { stock: box, others, paths: sim ? [] : turn ? all.map((r) => ({ moves: r.side === 'bottom' ? turnMoves(r.moves, turn) : r.moves, on: r.spec.key === pickedRow })) : camOverlay.paths, sim: sim?.grid ?? null };
  }, [camOverlay, boards, stockDraft, draftBox, plan, sim, pickedRow, suggesting]);

  const shownStock = stockDraft ? (typeof draftBox === 'string' ? null : draftBox) : plan && typeof plan.stock !== 'string' ? plan.stock : null;
  const reliefs = doc.reliefs;
  // Models sit below the stock top, or on the sketch plane until there is stock.
  const reliefs3d = useMemo(() => (reliefs ?? []).map((relief) => ({ relief, top: shownStock ? shownStock.top - relief.depth : relief.size[2] })), [reliefs, shownStock?.top]);

  // While a face is being picked, shade depths so the faces can be told apart.
  const shownDepth: DepthMode = (facePick || depthPick) && depthMode === 'off' ? 'grey' : depthMode;
  const depthModel = useMemo(() => (shownDepth === 'off' ? null : depthSide === 'bottom' ? flipModel(shownModel) : shownModel), [shownDepth, depthSide, shownModel]);
  const depthLevels = useMemo(() => (depthModel ? topView(depthModel) : []), [depthModel]);
  const depthPaint = useMemo(() => (depthModel ? depthLayers(depthModel) : []), [depthModel]);
  const buildProfiles = useMemo(() => {
    if (editingStep && editSelection.current === rawSelection) return editingStep.profiles;
    return profilesFromSelection(selection, loops, regions, doc.texts);
  }, [editingStep, rawSelection, selection, loops, regions, doc.texts]);
  // A step deleted (or undone away) while open closes the bar.
  useEffect(() => {
    if (build?.stepId && !editingStep) setBuild(null);
  }, [build, editingStep]);
  useEffect(() => {
    if (pattern?.id && !doc.patterns.some((p) => p.id === pattern.id)) setPattern(null);
  }, [pattern, doc]);
  useEffect(() => {
    if (!pattern) setCenterPick(false);
  }, [pattern]);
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
    pickFace({ kind: 'value', stepId: s.id, value: s.kind === 'extrude' && depthSide === 'bottom' ? 'bottom' : stepFace(s) });
  };

  const openPattern = (id: string | null) => {
    if (settingUp()) return;
    closeBars();
    setTool('select');
    if (view !== '2d' && !id) show('2d');
    // Its originals show picked while a pattern is changed.
    const p = id ? doc.patterns.find((x) => x.id === id) : undefined;
    if (p) setSelection(new Set(p.sources));
    setPattern({ id });
  };
  // Tracing a picture: view state until Trace adds the shapes.
  const { state: trace, open: openTrace } = useTrace(showError);
  const [cropping, setCropping] = useState(false);
  const [brush, setBrush] = useState<TraceBrush | null>(null);
  const closeTrace = () => {
    setCropping(false);
    setBrush(null);
    trace?.close();
  };
  /** Close whatever bar is open over the canvas. */
  const closeBars = () => {
    setInlayDraft(null);
    tools.stop();
    setOffsetOpen(false);
    setCloseOpen(false);
    setNodesOn(false);
    setBuild(null);
    setPattern(null);
    setNestDraft(null);
    setTextDraft(null);
  };
  // From the latest draft: a click in the drawing also finishes the box being typed in.
  const changeText = useCallback((patch: Partial<TextSpec>) => setTextDraft((d) => d && { ...d, spec: { ...d.spec, ...patch } }), []);
  /** Stock setup has the screen to itself: drawing and building wait until it is closed. */
  const settingUp = (): boolean => {
    if (stockDraft) showError('Stock setup is still open');
    return stockDraft !== null;
  };
  const openText = (id?: string) => {
    if (settingUp()) return;
    const text = id === undefined ? undefined : doc.texts.find((t) => t.id === id);
    const layerId = text ? doc.sketch.curves[text.curves[0]!]!.layerId : doc.activeLayerId;
    const layer = doc.layers.find((l) => l.id === layerId);
    if (layer && (layer.locked || !layer.visible)) return showError(`${layer.name} is ${layer.locked ? 'locked' : 'hidden'}`);
    closeTrace();
    closeBars();
    setTool('select');
    setSelection(new Set());
    if (view !== '2d') show('2d');
    setTextDraft(text ? editText(text) : newText(doc.units));
  };
  const openNodes = () => {
    if (settingUp()) return;
    closeBars();
    setTool('select');
    if (view !== '2d') show('2d');
    setNodes(new Set());
    setNodesOn(true);
  };
  /** Offset works on whole shapes: one line of a shape brings the rest of it. */
  const openOffset = () => {
    if (settingUp()) return;
    closeBars();
    setTool('select');
    setSelection((now) => wholeShapes(loops, new Set(), now));
    setOffsetOpen(true);
  };
  const openCloseShapes = () => {
    if (settingUp()) return;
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

  /** The curves the drawing tool in use, or the one before Dimension, drew last. */
  const drawn = useRef<readonly string[]>([]);
  const added = (before: BilldDocument) => Object.keys(store.getDocument().sketch.curves).filter((id) => !before.sketch.curves[id]);
  const dispatchDrawing = useCallback(
    (cmd: Command) => {
      const before = store.getDocument();
      const err = store.dispatch(cmd);
      if (!err && cmd.type === 'addCurves') drawn.current = added(before);
      return err;
    },
    [store],
  );
  /** The closed shapes among these curves, with the rest of a chain of lines. */
  const closedShapes = (ids: readonly string[]): string[] => {
    const now = store.getDocument();
    const there = new Set(ids.filter((id) => now.sketch.curves[id]));
    const all = findLoops(now);
    const own = loopsOf(all, there);
    return (own.length > 0 ? own : loopsOf(all, chainsOf(now, there))).flatMap((l) => l.curveIds);
  };
  /**
   * Going from the sketch to a build step keeps what is being drawn, without
   * its OK or Enter, and gives the shapes to build. Null: something typed is
   * wrong, so stay there. Undefined: nothing new, the selection stands.
   */
  const keepSketch = (): string[] | null | undefined => {
    const shapes = (ids: readonly string[]) => {
      const closed = closedShapes(ids);
      return closed.length > 0 ? closed : undefined;
    };
    if (isDrawTool(tool)) return view2d.current && !view2d.current.finish() ? null : shapes(drawn.current);
    if (tools.mode) return shapes(drawn.current);
    const ok = document.querySelector<HTMLButtonElement>('button[data-build="keep"]');
    if (!ok || ok.disabled) return undefined;
    const before = store.getDocument();
    // As a click on it: a red box in its bar takes the cursor instead.
    ok.click();
    if (redBoxNear(ok)) return null;
    const made = added(before);
    // A pattern's original is built along with its copies.
    return made.length > 0 ? shapes(pattern ? [...selectedCurves, ...made] : made) : undefined;
  };
  const openBuild = (kind: StepKind) => {
    if (settingUp()) return;
    const shapes = build ? undefined : keepSketch();
    if (shapes === null) return;
    closeBars();
    setTool('select');
    editSelection.current = null;
    if (shapes) setSelection(new Set(shapes));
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

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), Math.max(3000, toast.length * 70));
    return () => clearTimeout(t);
  }, [toast]);

  const tableShown = tableOpen && sections.has('variables');
  const boxNames = useMemo((): BoxNames => ({ units: doc.units, lookup: variableLookup(doc.variables), onError: showError }), [doc.units, doc.variables, showError]);
  const tracePicture = async (file: File) => {
    closeBars();
    setTool('select');
    setSelection(new Set());
    setCropping(false);
    setBrush(null);
    closeStockSetup();
    show('2d');
    // With stock set up, the picture starts in the middle of it.
    const st = plan && typeof plan.stock !== 'string' ? plan.stock : null;
    await openTrace(file, st ? [(st.minX + st.maxX) / 2, (st.minY + st.maxY) / 2] : null);
  };
  // Show the whole picture when a new one opens or it is cropped.
  const traceArea = trace?.area;
  useEffect(() => {
    if (!trace) return;
    const { x, y, width, height, scale } = trace.overlay;
    view2d.current?.fit(x, y, x + width * scale, y + height * scale);
  }, [traceArea]);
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
      if (!sections.has('trace') || partJob || closing || leftCopies.length || bitsOpen || settingsOpen || fromFusion || stl || simScreen) return;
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
    if (id !== 'select' && settingUp()) return;
    // A shape with its sizes typed is drawn first, or stays put with the wrong box red. Building picks it too (openBuild).
    const builds = id === 'ext' || id === 'cut' || id === 'carve';
    if (isDrawTool(tool) && id !== tool && !builds && id !== 'table' && view2d.current && !view2d.current.finish()) return;
    // What only opens something, or acts at once.
    if (id === 'close') return closeOpen ? setCloseOpen(false) : openCloseShapes();
    if (id === 'table') return setTableOpen((o) => !o);
    if (id === 'importFile') return importInput.current?.click();
    if (id === 'trace') return pictureInput.current?.click();
    if (id === 'stl') return void importStl();
    if (id === 'fusion') return void importFusion();
    if (id === 'inlay') return void openInlay(null);
    const op = [...ALL_OPS, ...CARVE_OPS].find((o) => o === id);
    if (op) return isReliefOp(op) ? newCarving(op) : void newToolpath(op);
    // Picks on the canvas would swallow the tool's clicks.
    setTpShapePick(null);
    setStockPick(null);
    if (builds) {
      setNestDraft(null);
      if (build && !build.stepId && build.kind === (id === 'ext' ? 'extrude' : id)) return setBuild(null);
      return openBuild(id === 'ext' ? 'extrude' : id);
    }
    if (id === 'pat') return pattern && !pattern.id ? setPattern(null) : openPattern(null);
    if (id === 'nest') return nesting ? setNestDraft(null) : openNest();
    if (id === 'nodes') return nodesOn ? setNodesOn(false) : openNodes();
    if (id === 'dim' || id === 'con' || id === 'fil') {
      const again = tools.mode === id;
      closeBars();
      if (again) return;
      // Clicks go to one tool at a time.
      setStockPick(null);
      setTpShapePick(null);
      setTool('select');
      tools.start(id, selectedCurves);
      setSelection(new Set());
      if (view !== '2d') show('2d');
      return;
    }
    if (id === 'text') return textDraft ? setTextDraft(null) : openText();
    const offsetWasOpen = offsetOpen;
    closeBars();
    if (id === 'off') {
      if (!offsetWasOpen) openOffset();
      return;
    }
    if (id !== 'select' && id !== 'trim' && !isDrawTool(id)) return;
    if (id === 'trim') {
      setSelection(new Set());
      if (view !== '2d') show('2d');
    } else if (id !== 'select') {
      const layer = doc.layers.find((l) => l.id === doc.activeLayerId);
      if (layer && (layer.locked || !layer.visible)) {
        showError(`${layer.name} is ${layer.locked ? 'locked' : 'hidden'}`);
        return;
      }
      setSelection(new Set());
      drawn.current = [];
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
    for (const { outer } of splitPicks) {
      outer.polygon.forEach((a, i) => (best = Math.min(best, distToSegment(p, a, outer.polygon[(i + 1) % outer.polygon.length]!))));
      if (pointInPolygon(p, outer.polygon)) inside = true;
    }
    if (!isFinite(best) || best <= 0) return;
    offsetDistance.setText(formatLength(best, doc.units, false));
    setOffsetSide(inside ? 'in' : 'out');
  };
  const previewText = useCallback((cmd: SetText | null) => setGhost(cmd && { type: 'addCurves', points: cmd.points, curves: cmd.curves }), []);
  /** Switch sections on or off, and say what that did besides. The job stays as it is, with everything it uses still there. */
  const switchSections = (next: Sections, asked: readonly SectionId[]): string => {
    setSwitched(next);
    saveSections(next);
    const off = [...switched].filter((id) => !next.has(id));
    const also = [...next].filter((id) => !switched.has(id) && !asked.includes(id));
    const alsoOff = off.filter((id) => !asked.includes(id));
    const kept = off.filter((id) => used.has(id));
    if (off.length > 0) {
      // Nothing may stay open that can no longer be reached.
      closeTrace();
      closeBars();
      setTool('select');
      setNodes(new Set());
    }
    return [
      also.length ? `Also on: ${labelsOf(also)}` : '',
      alsoOff.length ? `Also off: ${labelsOf(alsoOff)}` : '',
      kept.length ? `Still used by this job: ${labelsOf(kept)}` : '',
      off.includes('machines') && machineFor(pickedMachine, next).id !== pickedMachine.id ? 'G-code is now for Mach3' : '',
    ]
      .filter(Boolean)
      .join('. ');
  };
  const toolDone = useCallback(() => setTool('select'), []);

  /** The toolpath whose row was picked, unless something in the drawing was picked after it. */
  const pickedToolpaths = () => (pickedRow === null ? [] : [pickedRow, ...morePicked].flatMap((k) => doc.toolpaths.filter((t) => t.key === k)));
  const pickedToolpath = () => ((rowPickedLast.current || selectedCurves.size === 0) && pickedRow !== null ? doc.toolpaths.find((t) => t.key === pickedRow) : undefined);
  const deleteSelection = () => {
    const tp = !tools.open ? pickedToolpath() : undefined;
    if (tp) {
      for (const t of pickedToolpaths()) {
        // Deleting one may have taken another that follows it.
        if (!store.getDocument().toolpaths.some((x) => x.id === t.id)) continue;
        const err = store.dispatch({ type: 'deleteToolpath', id: t.id });
        if (err) showError(err);
        else if (openToolpath === t.id) setOpenToolpath(null);
      }
      setPickedRow(null);
      return;
    }
    if (tools.open) {
      tools.send({ type: 'deleteConstraints', ids: [tools.open] });
      return;
    }
    if (selectedCurves.size === 0 && pickedRelief && doc.reliefs?.some((r) => r.id === pickedRelief)) {
      const err = store.dispatch({ type: 'deleteRelief', id: pickedRelief });
      if (err) showError(err);
      return;
    }
    if (selectedCurves.size === 0) return;
    const err = store.dispatch({ type: 'deleteCurves', ids: [...selectedCurves] });
    if (err) showError(err);
    else setSelection(new Set());
  };
  const selectAll = () => {
    if (nodesOn) return setNodes(new Set(curvesAtPoints(doc.sketch).keys()));
    setTool('select');
    rowPickedLast.current = false;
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
    rowPickedLast.current = false;
    setSelection(new Set(ids));
    setLockSize(true);
    setToast(importedMessage(out, next, ids));
    // Show the whole drawing once it is in.
    setTimeout(() => view2d.current?.home(), 50);
  };

  const readFusion = (text: string) => {
    try {
      const file = parseParts(text);
      readImport(file, store.getDocument());
      setFusionFile(file);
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
    setFusionFile(null);
    closeStockSetup();
    closeTrace();
    closeBars();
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
  const importStl = async () => {
    try {
      const f = await openBytes({ name: 'STL model', extensions: ['stl'] });
      if (!f) return;
      const name = baseName(f.path).replace(/\.stl$/i, '');
      setStl({ name, read: null });
      const read = await loadStl(f.data.buffer);
      if (typeof read === 'string') {
        setStl(null);
        return showError(read);
      }
      setStl({ name, read });
    } catch (e) {
      setStl(null);
      showError(e instanceof Error ? e.message : String(e));
    }
  };

  // For the browser tests: show a known area so they can click at known spots.
  useEffect(() => {
    const w = window as unknown as { billdcam?: Record<string, unknown> };
    if (w.billdcam) w.billdcam.fitView = (minX: number, minY: number, maxX: number, maxY: number) => view2d.current?.fit(minX, minY, maxX, maxY);
  }, []);

  const openNest = () => {
    if (activeBoard(doc)?.inlay) return showError('Nothing can be nested on a plug');
    closeTrace();
    closeBars();
    closeStockSetup();
    setTpShapePick(null);
    setTool('select');
    setSim(null);
    setCamOpen(true);
    show('2d');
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
  const applyLayout = async () => {
    const box = nestDraft && nestBox(nestDraft);
    if (!nestDraft || !box || !nestParts || !nestState.result) return;
    const { doc: now, plan } = await planNow(true);
    // The layout is for the job as it was.
    if (now !== doc) return;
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
    if (stockDraft) return;
    if (doc.stock) return startStockSetup(doc.stock);
    const empty = emptyStock(library);
    startStockSetup({
      ...empty,
      size: doc.sheets ? { kind: 'box', ...doc.sheets.box } : defaultStockSize(doc, camModel(doc)) ?? empty.size,
      thickness: modelHeight(camModel(doc)) !== null ? { kind: 'model' } : empty.thickness,
    });
  };
  /** The stock setup screen, on this stock. It opens in 3D, and closing it goes back to the view there was. */
  const startStockSetup = (stock: Stock, adding = false) => {
    setupFrom.current = { stock, board: activeBoard(store.getDocument())?.id ?? null, view: stockDraft ? setupFrom.current!.view : view };
    setAddingBoard(adding);
    setBoardName(null);
    setStockPick(null);
    setTpShapePick(null);
    closeTrace();
    closeBars();
    setTool('select');
    setSim(null);
    setCamOpen(true);
    setStockDraft(stock);
    if (!stockDraft) show('3d');
  };
  /** Puts the open setup in the job, unless nothing in it was changed. False if it can't be. */
  const keepStockSetup = (): boolean => {
    if (!stockDraft) return true;
    const untouched = stockDraft === setupFrom.current?.stock && boardName === null;
    if (untouched && (addingBoard || doc.stock)) return true;
    const err = typeof draftBox === 'string' ? draftBox : sendStock();
    if (err) showError(err);
    return !err;
  };
  const sendStock = (): string | null => {
    const pushes = draft?.pushes ?? [];
    if (typeof pushes === 'string') return pushes;
    const cmd: Command = addingBoard
      ? { type: 'addBoard', stock: stockDraft!, ...(boardName !== null ? { name: boardName } : {}) }
      : { type: 'setStock', stock: stockDraft!, ...(boardName !== null ? { boardName } : {}) };
    const err = store.dispatch(pushes.length ? { type: 'batch', commands: [cmd, ...pushes] } : cmd);
    if (!err && stockDraft!.endAt) saveEndAt(stockDraft!.endAt);
    if (!err && stockDraft!.tiling) saveTravel(stockDraft!.tiling);
    return err;
  };
  /** Another of the job's stocks, from the tabs of the setup screen. */
  const setUpBoard = (id: string) => {
    if (!keepStockSetup()) return;
    // The first of two is named only once the second is in the job.
    const known = store.getDocument().boards?.some((b) => b.id === id);
    const err = known ? store.dispatch({ type: 'setActiveBoard', id }) : null;
    if (err) return showError(err);
    startStockSetup(store.getDocument().stock!);
  };
  const keepLibrary = (next: BitLibrary) => {
    setLibrary(next);
    if (!saveLibrary(next)) showError('Couldn’t save the bit library on this computer');
  };
  /** OK in the bit library: bring what changed into the open job, and keep the library even if the job can't take it. */
  const saveBits = (next: BitLibrary, picked?: string) => {
    const inUse = new Set(allToolpaths(doc).map((t) => t.toolId));
    if (doc.stock) {
      const material = jobMaterial(doc.stock.material, library, next, inUse, picked);
      if (JSON.stringify(material) !== JSON.stringify(doc.stock.material)) {
        const err = store.dispatch({ type: 'setStock', stock: { ...doc.stock, material } });
        if (err) showError(err);
      }
      // Stock of another material keeps its own copy of the bits.
      const others = (doc.boards ?? []).flatMap((b): Command[] => {
        const stock = b.setup?.stock;
        if (!stock || stock.material.id === doc.stock!.material.id) return [];
        const now = jobMaterial(stock.material, library, next, inUse);
        return JSON.stringify(now) === JSON.stringify(stock.material) ? [] : [{ type: 'setActiveBoard', id: b.id }, { type: 'setStock', stock: { ...stock, material: now } }];
      });
      if (others.length) {
        const err = store.dispatch({ type: 'batch', commands: [...others, { type: 'setActiveBoard', id: activeBoard(doc)!.id }] });
        if (err) showError(err);
      }
      const id = bitsOpen?.toolpath;
      if (picked && id && doc.toolpaths.find((t) => t.id === id)?.toolId !== picked) {
        const err = store.dispatch({ type: 'updateToolpath', id, patch: { toolId: picked } });
        if (err) showError(err);
      }
    }
    // A stock setup still open holds its own copy of the material.
    if (stockDraft) {
      const draft = { ...stockDraft, material: jobMaterial(stockDraft.material, library, next, inUse) };
      // Changing bits doesn't count as a change to the stock.
      if (stockDraft === setupFrom.current?.stock) setupFrom.current = { ...setupFrom.current, stock: draft };
      setStockDraft(draft);
    }
    if (next !== library) keepLibrary(next);
    setBitsOpen(null);
  };
  /** Stock setup for one more board: its size is empty; zero, safe Z, end position and material start as the open board's. */
  const addBoard = (pick: StockPick | null = null) => {
    if (!keepStockSetup()) return;
    const now = store.getDocument();
    if (!now.stock) return openStockSetup();
    const empty = emptyStock(library);
    const { x, y } = nextBoardSpot(now);
    const { zZero, xyZero, safeZ, endAt, material } = now.stock;
    startStockSetup({ ...empty, size: { kind: 'box', minX: x, minY: y, maxX: NaN, maxY: NaN }, zZero, xyZero: xyZero.kind === 'anchor' ? xyZero : empty.xyZero, safeZ, ...(endAt ? { endAt } : {}), material }, true);
    // Picks happen in the 2D view.
    if (pick) show('2d');
    setStockPick(pick);
  };
  /** Stock setup for a side of a part: the next click picks the side. */
  const addSide = () => addBoard('side');
  /** Inlay settings: for the selected shapes, or for an inlay already in the job. */
  const openInlay = async (id: string | null, picked: ReadonlySet<string> = selection) => {
    setCamOpen(true);
    if (!doc.stock) {
      openStockSetup();
      return showError('Set up stock first');
    }
    if (settingUp()) return;
    let shapes: readonly string[] = [];
    if (id === null) {
      const whole = new Set([...picked].flatMap((c) => (c.startsWith(AREA) ? [c] : connectedChain(doc, c))));
      shapes = toolpathShapes(whole, findLoops(doc, true), regions, 'vcarve');
      const on = doc.boards ? [...boardsOfShapes(doc, shapes)] : [];
      if (on.length > 1) return showError('Those shapes are on different stock');
      if (on[0]) openBoardSheet(on[0], null);
      if (activeBoard(store.getDocument())?.inlay) return showError('Open the stock to inlay first');
      if (picked.size > 0 && shapes.length === 0) showError('Nothing closed is selected');
    }
    closeTrace();
    closeBars();
    setTool('select');
    setSim(null);
    setTpShapePick(null);
    if (view !== '2d') show('2d');
    if (id === null) {
      const { doc: now, plan } = await planNow(true);
      const thickness = plan && typeof plan.stock !== 'string' ? plan.stock.top - plan.stock.bottom : NaN;
      setInlayDraft({ ...newInlay(now.units, shapes, thickness), ...lastInlay.current });
    } else {
      const now = store.getDocument();
      const { name: _, ...inlay } = now.inlays!.find((n) => n.id === id)!;
      const { thickness } = setupOf(now, plugBoard(now, id)!).stock;
      setInlayDraft({ ...inlay, name: null, thickness: thickness.kind === 'custom' ? thickness.t : NaN });
    }
    setInlayPick(id === null && shapes.length === 0);
  };
  const applyInlay = () => {
    if (!inlayDraft || !inlayJob?.id) return;
    const err = store.dispatch(inlayCommand(inlayDraft));
    if (err) return showError(err);
    if (inlayDraft.id === null) {
      const { kind, pocketDepth, glueGap, sawGap, clearance } = inlayDraft;
      lastInlay.current = { kind, pocketDepth, glueGap, sawGap, clearance };
      setSelection(new Set());
    }
    setInlayDraft(null);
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
    if (setupFrom.current) show(setupFrom.current.view);
    setupFrom.current = null;
    setAddingBoard(false);
    setBoardName(null);
    setStockDraft(null);
    setStockPick(null);
  };
  /** A toolpath straight from the drawing: it cuts the selected shapes, or waits for them to be clicked. */
  const newToolpath = async (op: OpKind, picked: ReadonlySet<string> = sections.has('vectors') ? selection : new Set()) => {
    setCamOpen(true);
    if (!doc.stock) {
      openStockSetup();
      return showError('Set up stock first');
    }
    if (settingUp()) return;
    // One line of a shape stands for the whole shape.
    const whole = new Set([...picked].flatMap((id) => (id.startsWith(AREA) ? [id] : connectedChain(doc, id))));
    const shapes = toolpathShapes(whole, findLoops(doc, true), regions, op);
    // The toolpath goes with the board the shapes are on.
    const on = doc.boards ? [...boardsOfShapes(doc, shapes)] : [];
    if (on.length > 1) return showError('Those shapes are on different stock');
    if (on[0]) openBoardSheet(on[0], null);
    // Depths can come from the Cut or Extrude that made the shapes.
    const { doc: now, plan } = op !== 'vcarve' && shapes.length > 0 ? await planNow(true) : { doc: store.getDocument(), plan: null };
    if (activeBoard(now)?.inlay) return showError('A plug is cut by its inlay');
    const material = now.stock!.material;
    // In a two-sided job it cuts the face the panel lists.
    const side = now.stock!.twoSided && camSideTab === 'bottom' ? ('bottom' as const) : undefined;
    const depths = plan ? depthsForShapes(now, plan, shapes, side) : null;
    const id = `T${now.nextId}`;
    const n = now.toolpaths.filter((t) => t.op === op && !t.clears).length + 1;
    // Nothing to cut yet: no toolpath until a shape is clicked (Bill, 12-27).
    if (shapes.length === 0) {
      if (picked.size > 0) showError('Nothing closed is selected');
      closeTrace();
      closeBars();
      setTool('select');
      if (view !== '2d') show('2d');
      setTpShapePick(`${NEW_PICK}${op}`);
      return;
    }
    const err = store.dispatch({
      type: 'addToolpath',
      toolpath: startToolpath({ name: `${OP_NAMES[op]} ${n}`, op, toolId: bitFor(op, material), direction: 'climb', tabs: 0, enabled: true, shapes, ...(side ? { side } : {}), ...depths }, sections),
    });
    if (err) return showError(err);
    closeTrace();
    closeBars();
    setTool('select');
    freshToolpath.current = id;
    setOpenToolpath(id);
    setPickedRow(id);
    rowPickedLast.current = true;
    setTpShapePick(null);
  };
  /** A face clicked for a toolpath's cut depth: down to it from where the toolpath starts, following the model. */
  const pickDepth = (p: Vec) => {
    const id = depthPick;
    setDepthPick(null);
    const tp = doc.toolpaths.find((t) => t.id === id);
    if (!tp || !plan || typeof plan.stock === 'string') return;
    const level = faceAt(doc, p, doc.steps.length);
    if (!level) return showError('Nothing is built there');
    const step = level.kind === 'value' ? doc.steps.find((s) => s.id === level.stepId) : undefined;
    const face = step && level.kind === 'value' ? `${step.name.replace(/\s+/g, '')}.${level.value}` : null;
    const z = level.kind === 'height' ? level.z : null;
    const start = tp.startDepthExpr ? `(${tp.startDepthExpr})` : tp.startDepth ? formatLength(tp.startDepth, doc.units, false) : null;
    const down = face ? `Stock.top - ${face}` : formatLength(plan.stock.top - z!, doc.units, false);
    const expr = start ? `${down} - ${start}` : down;
    const err = store.dispatch({ type: 'updateToolpath', id: tp.id, patch: { cutDepth: undefined, cutDepthExpr: expr, cutDepthUnits: doc.units } });
    if (err) showError(err);
  };
  /** A spot clicked for a tab: it goes on the nearest place of the cut. Stays on for more until Done or Esc. */
  const pickTab = (p: Vec) => {
    const tp = store.getDocument().toolpaths.find((t) => t.id === tabPick);
    if (!tp) return setTabPick(null);
    const err = store.dispatch({ type: 'updateToolpath', id: tp.id, patch: { tabPoints: [...(tp.tabPoints ?? []), { x: p[0], y: p[1] }], tabs: Math.max(1, tp.tabs) } });
    if (err) showError(err);
  };
  /** The first shape clicked for a new toolpath: only now is the toolpath made. Its id, or null. */
  const startPickedToolpath = (op: OpKind): string | null => {
    const now = store.getDocument();
    if (!now.stock) return null;
    const side = now.stock.twoSided && camSideTab === 'bottom' ? ('bottom' as const) : undefined;
    const id = `T${now.nextId}`;
    const n = now.toolpaths.filter((t) => t.op === op && !t.clears).length + 1;
    const err = store.dispatch({
      type: 'addToolpath',
      toolpath: startToolpath({ name: `${OP_NAMES[op]} ${n}`, op, toolId: bitFor(op, now.stock.material), direction: 'climb', tabs: 0, enabled: true, shapes: [], ...(side ? { side } : {}) }, sections),
    });
    if (err) {
      showError(err);
      return null;
    }
    freshToolpath.current = id;
    setOpenToolpath(id);
    setPickedRow(id);
    rowPickedLast.current = true;
    setTpShapePick(id);
    return id;
  };
  /** A toolpath that carves the picked 3D model, or the newest one. */
  const newCarving = (op: OpKind) => {
    const list = doc.reliefs ?? [];
    const relief = list.find((r) => r.id === pickedRelief) ?? list[list.length - 1];
    if (!relief) return showError('Import an STL file first');
    const material = doc.stock?.material;
    setCamOpen(true);
    if (!material) {
      openStockSetup();
      return showError('Set up stock first');
    }
    if (settingUp()) return;
    const rough = op === 'relief3dRough';
    // The bit the last toolpath of this kind used, else the first that fits.
    const last = [...doc.toolpaths].reverse().find((t) => t.op === op);
    const fits = material.tools.find((t) => (rough ? t.id === material.pocketTool : t.type === 'ball' || t.type === 'taperball'));
    const toolId = last?.toolId ?? fits?.id;
    if (!toolId) return showError('The bit library has no ball nose');
    const id = `T${doc.nextId}`;
    const n = doc.toolpaths.filter((t) => t.op === op).length + 1;
    const err = store.dispatch({
      type: 'addToolpath',
      toolpath: startToolpath({ name: `${OP_NAMES[op]} ${n}`, op, toolId, direction: 'climb', tabs: 0, enabled: true, carve: { relief: relief.id, area: 'outline', ...(rough ? { leave: 0.02 * MM_PER_INCH } : {}) } }, sections),
    });
    if (err) return showError(err);
    closeTrace();
    closeBars();
    setTool('select');
    setTpShapePick(null);
    // Models are carved from the top.
    setCamSide('top');
    freshToolpath.current = id;
    setOpenToolpath(id);
    setPickedRow(id);
    rowPickedLast.current = true;
  };
  const setZeroSpot = useCallback((fx: 0 | 0.5 | 1, fy: 0 | 0.5 | 1) => setStockDraft((d) => d && { ...d, xyZero: { kind: 'anchor', fx, fy } }), []);
  const camPick = useMemo((): CamPick | null => {
    if (centerPick) {
      return {
        kind: 'point',
        snaps: [],
        onPoint: (t) => {
          setPickedCenter((c) => ({ x: t.p[0], y: t.p[1], ...(t.pointId ? { pointId: t.pointId } : {}), n: (c?.n ?? 0) + 1 }));
          setCenterPick(false);
        },
      };
    }
    if (textDraft) {
      return {
        kind: 'point',
        snaps: plan && typeof plan.stock !== 'string' ? boxSnaps(plan.stock) : [],
        onPoint: (t) => {
          changeText({ at: { x: t.p[0], y: t.p[1] } });
          // The click took the keys; typing goes on in the text box.
          setTimeout(() => document.querySelector<HTMLElement>('.text-box')?.focus());
        },
      };
    }
    const pendingOp = tpShapePick?.startsWith(NEW_PICK) && !stockDraft ? (tpShapePick.slice(NEW_PICK.length) as OpKind) : null;
    const tp = tpShapePick && !stockDraft ? doc.toolpaths.find((t) => t.id === tpShapePick && t.shapes) : undefined;
    if (tp || pendingOp) {
      return {
        kind: 'shape',
        onShape: (p, tol) => pickInTurn(async () => {
          // A click on empty space doesn't start a toolpath.
          if (pendingOp && !shapePicker(store.getDocument())(p, tol)) return;
          const tpId = pendingOp ? startPickedToolpath(pendingOp) : tpShapePick;
          if (!tpId) return;
          // The shapes as the click before left them, and depths to go with them.
          const { doc, plan } = await planNow(true);
          const tp = doc.toolpaths.find((t) => t.id === tpId);
          if (!tp?.shapes) return;
          // Each click adds a shape, or takes it off again.
          const loops = findLoops(doc, true);
          const at = shapePicker(doc)(p, tol);
          if (!at) return;
          // A copy that came with its original is taken off along with it.
          const own = tp.shapes.find((k) => k === at.key || keysWithCopies(doc, [k]).includes(at.key));
          const hit = (own && loopTable(doc).get(own)) || at;
          // A V-carve takes a shape with everything inside it: artwork comes as one piece.
          // So does text, whatever cuts it.
          const text = textOf(doc, hit.curveIds[0] ?? '');
          const letters = text ? loopsInText(loops, text) : [];
          const keysHit = [...new Set((letters.length > 0 ? (tp.op === 'profileOutside' ? loopsOf(letters, new Set(text!.curves), true) : letters) : tp.op === 'vcarve' ? [hit, ...loopsWithin(loops, hit)] : [hit]).map((l) => l.key))];
          const rest = tp.shapes!.filter((k) => !keysHit.includes(k));
          const shapes = tp.shapes!.includes(hit.key) ? rest : [...rest, ...keysHit];
          // Depths come from the Cut or Extrude that made the shapes, until the user types their own.
          const keys = ['startDepth', 'startDepthExpr', 'cutDepth', 'cutDepthExpr'] as const;
          const before = plan ? depthsForShapes(doc, plan, tp.shapes!, tp.side) ?? {} : {};
          const auto = tp.op !== 'vcarve' && keys.every((k) => tp[k] === undefined || tp[k] === before[k]);
          const after = auto && plan ? depthsForShapes(doc, plan, shapes, tp.side) : null;
          const depths = auto ? Object.fromEntries(keys.map((k) => [k, after?.[k]])) : {};
          const err = store.dispatch({ type: 'updateToolpath', id: tp.id, patch: { shapes, ...depths } });
          if (err) showError(err);
        }),
      };
    }
    if (inlayDraft && inlayPick) {
      return {
        kind: 'shape',
        onShape: (p, tol) => {
          const loops = findLoops(doc, true);
          const at = shapePicker(doc)(p, tol);
          if (!at) return;
          // A pattern's copy stands for its original, and an area between crossing lines for itself.
          const own = inlayDraft.shapes.find((k) => k === at.key || keysWithCopies(doc, [k]).includes(at.key));
          const hit = (own && loopTable(doc).get(own)) || at;
          // Artwork comes as one piece: a shape with everything inside it, or all of a text.
          const whole = loops.find((l) => l.key === hit.key);
          const text = textOf(doc, hit.curveIds[0] ?? '');
          const letters = text ? loopsInText(loops, text) : [];
          const keys = letters.length > 0 ? letters.map((l) => l.key) : whole ? loopsWithin(loops, whole).map((l) => l.key) : [hit.key];
          const rest = inlayDraft.shapes.filter((k) => !keys.includes(k));
          setInlayDraft({ ...inlayDraft, shapes: inlayDraft.shapes.includes(hit.key) ? rest : [...rest, ...keys] });
        },
      };
    }
    if (!stockDraft || !stockPick) return null;
    if (stockPick === 'rect') {
      return {
        kind: 'rect',
        onRect: (a, b) => {
          setStockDraft(withSize(stockDraft, { kind: 'box', minX: Math.min(a[0], b[0]), minY: Math.min(a[1], b[1]), maxX: Math.max(a[0], b[0]), maxY: Math.max(a[1], b[1]) }));
          setStockPick(null);
        },
      };
    }
    if (stockPick === 'side') {
      const edges = sideEdges(doc);
      return {
        kind: 'line',
        lineAt: (p) => nearestSide(edges, p)?.id ?? null,
        onLine: (edge) => {
          const { size } = stockDraft;
          const { x, y } = nextBoardSpot(doc);
          const { twoSided: _, ...one } = withSize(stockDraft, size.kind === 'side' ? { ...size, edge } : newSide(edge, x, y));
          setStockDraft({ ...one, thickness: size.kind === 'side' ? one.thickness : { kind: 'model' } });
          setStockPick(null);
        },
      };
    }
    if (stockPick === 'shape') {
      return {
        kind: 'shape',
        onShape: (p, tol) => {
          // A shape whose outline was clicked, else the smallest one around the click.
          const hit = shapePicker(doc)(p, tol);
          if (!hit) return showError('Click a closed shape');
          const margin = stockDraft.size.kind === 'shape' ? stockDraft.size.margin : 0.5 * MM_PER_INCH;
          setStockDraft(withSize(stockDraft, { kind: 'shape', key: hit.key, margin }));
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
  }, [stockDraft, stockPick, draftBox, doc, showError, tpShapePick, store, plan, centerPick, textDraft !== null, changeText, inlayDraft, inlayPick]);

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
  const jobName = () => {
    const path = jobPath ?? suggestedPath;
    return path ? baseName(path).replace(/\.billd$/i, '') : 'job';
  };
  /** The job on screen now comes from (or was just saved to) `path`. */
  const setJobFile = (path: string | null, suggested: string | null = null) => {
    setJobPath(path);
    setSuggestedPath(suggested);
    autosave.jobPath = path ?? suggested;
  };
  /** The open job as the simulator plays it, or why it can't be. */
  const simJob = async (): Promise<SimJob | string> => {
    const { doc, plan } = await planNow();
    if (!plan) return doc.stock ? 'Toolpaths not calculated' : 'Set up stock first';
    const st = plan.stock;
    if (typeof st === 'string') return st;
    // 3D carving has finer detail and too many moves to play, so its files aren't written for it.
    const carved = plan.rows.some((r) => r.toolpath?.enabled && isReliefOp(r.spec.op));
    const jobs = postJobs(doc, plan, jobName());
    if (typeof jobs === 'string') return jobs;
    const faces = carved ? [] : simFaces(doc, plan, jobName(), machine);
    if (typeof faces === 'string') return faces;
    const whole = async () => {
      const res = await finishedCut(doc, plan, st);
      return typeof res === 'string' ? res : fromZero(plan, res);
    };
    return { faces, ...(carved || plan.two ? { finish: whole } : {}) };
  };
  /** The cut stock at the end of the job, worked out in the background. */
  const finishedCut = (doc: BilldDocument, plan: CamPlan, st: StockBox) => {
    const carved = plan.rows.some((r) => r.toolpath?.enabled && isReliefOp(r.spec.op));
    return simulateJobWith(simulateInBackground, doc, plan, jobName(), carved ? cellFor(st, 0.15, 1.5e6) : Math.max(0.2, Math.max(st.maxX - st.minX, st.maxY - st.minY) / 700), machine);
  };
  /** The simulator with G-code files to be picked. The open job is there to go back to as soon as it is calculated. */
  const simulateFiles = async () => {
    if (settingUp()) return;
    setSimScreen({ job: 'Calculating toolpaths', openFirst: true });
    const job = await simJob();
    setSimScreen((s) => s && { ...s, job });
  };
  const simulateJob = async () => {
    if (sim) return setSim(null);
    if (settingUp()) return;
    setSimBusy(true);
    if (sections.has('simulator')) {
      const job = await simJob();
      setSimBusy(false);
      return typeof job === 'string' ? showError(job) : setSimScreen({ job, openFirst: false });
    }
    // Without the simulator: the finished cut, in the 3D view.
    const { doc, plan } = await planNow();
    setSimBusy(false);
    if (!plan || typeof plan.stock === 'string') return;
    const run = ++simRun.current;
    setSimBusy(true);
    void finishedCut(doc, plan, plan.stock).then((res) => {
      // The job changed meanwhile: what was simulated no longer counts.
      if (run !== simRun.current) return;
      setSimBusy(false);
      if (typeof res === 'string') return showError(res);
      setSim(res);
      setSimProblems(res.hits.map((h) => hitText(h, doc.units)));
      show('3d');
    });
  };
  /** What this board's G-code files start with: the job, and the board when there are several. */
  const programName = () => [jobName(), activeBoard(store.getDocument())?.name].filter(Boolean).join(' ');
  const saveGcode = async (mode: FileMode, all = false, picked = false) => {
    setGcodeMenu(false);
    planner.want(store.getDocument(), store.opened);
    const only = picked ? pickedToolpaths().map((t) => t.id) : undefined;
    const files = await planner.files({ every: all && !only ? jobName() : null, programName: programName(), mode, machine, ...(only ? { only } : {}) });
    if (files === null) return;
    if (typeof files === 'string') return showError(files);
    try {
      const where = await saveFiles(files, { name: `${machine.name} G-code`, extensions: [...new Set([machine.fileExtension, 'tap', 'nc', 'txt'])] }, 'Folder for the G-code files');
      if (where) setToast(files.length === 1 ? `Saved ${where}` : `Saved ${files.length} files to ${where}`);
    } catch (e) {
      showError(String(e));
    }
  };
  const startSaveGcode = async () => {
    // From the menu too: the file would have the number in use, not the red one that shows.
    const red = document.querySelector<HTMLInputElement>('.panel-right input[aria-invalid="true"]');
    if (red) {
      red.focus();
      return showError(`${red.getAttribute('aria-label')}: ${red.title}`);
    }
    const { doc, plan } = await planNow();
    if (!plan) return;
    // Files are per sheet and per face, so only toolpaths that would share one matter.
    let many: boolean;
    if (doc.sheets && doc.sheets.count > 1) many = doc.toolpaths.filter((t) => t.enabled).length > 1;
    else {
      const jobs = postJobs(doc, plan, jobName());
      if (typeof jobs === 'string') return showError(jobs);
      many = jobs.some(({ job }) => job.operations.length > 1);
    }
    setSaveAll(false);
    setSavePicked(false);
    if (many || (doc.boards?.length ?? 0) > 1) setGcodeMenu(true);
    else void saveGcode('perBit');
  };

  const JOB_FILTER = { name: 'BilldCAM job', extensions: [FILE_EXTENSION] };
  /** False when it wasn't saved. */
  const saveJob = async (as: boolean): Promise<boolean> => {
    try {
      const path = !as && jobPath ? jobPath : await askSavePath(suggestedPath ?? `${jobName()}.${FILE_EXTENSION}`, JOB_FILTER);
      if (!path) return false;
      // Not the document on screen: a box may have sent its number a moment ago.
      const now = store.getDocument();
      await saveTo(path, serializeDocument(now));
      setJobFile(path);
      store.markSaved(now);
      setToast(`Saved ${baseName(path)}`);
      return true;
    } catch (e) {
      showError(String(e));
      return false;
    }
  };
  const confirmDiscard = () => !store.isDirty() || window.confirm('Discard changes to this job?');
  /** Close whatever was open or picked in the job before. */
  const startAfresh = () => {
    setSelection(new Set());
    closeStockSetup();
    closeTrace();
    closeBars();
    setBitsOpen(null);
    setTpShapePick(null);
    // Its settings belong to the job before: Cancel must not put them into this one.
    setOpenToolpath(null);
    editStart.current = null;
    setPickedRow(null);
    setPickedRelief(null);
    setTool('select');
    setJobCount((n) => n + 1);
  };
  /** Put a job read from a file, or a recovered one, on screen. */
  const showJob = (read: BilldDocument, path: string | null, suggested: string | null = null) => {
    const next = settleHoles(read);
    store.replace(next, path === null);
    setJobFile(path, suggested);
    startAfresh();
    const off = [...sectionsUsed(next)].filter((id) => !switched.has(id));
    if (off.length) setToast(`This job uses ${labelsOf(off)}`);
    setTimeout(() => view2d.current?.home(), 50);
  };
  const openJob = async () => {
    if (!confirmDiscard()) return;
    try {
      const f = await openFile(JOB_FILTER);
      if (!f) return;
      const next = parseDocument(f.text);
      const unread = unreadSettings(f.text, next);
      if (unread.length) setPartJob({ doc: next, name: baseName(f.path), suggested: copyPath(f.path), unread });
      else showJob(next, f.path);
    } catch (e) {
      showError(e instanceof Error ? e.message : String(e));
    }
  };
  const newJob = () => {
    if (!confirmDiscard()) return;
    store.replace(createDocument(settings.units));
    setJobFile(null);
    startAfresh();
    setCamOpen(true);
  };

  // Work left behind by a crash or a close without saving is offered once, at start.
  useEffect(() => {
    autosave.onError = showError;
    autosave.left().then(setLeftCopies, (e) => showError(`Autosave failed: ${String(e)}`));
  }, [autosave, showError]);
  useEffect(() => autosave.enable(switched.has('autosave')), [autosave, switched]);
  const openCopy = async (copy: LeftCopy) => {
    if (!confirmDiscard()) return;
    try {
      // Opened as a new unsaved job, so Save asks where and the saved file stays as it is.
      const next = parseRecovery(copy.text);
      const suggested = recoveredPath(recoveryPath(copy.text) ?? null);
      const unread = unreadInRecovery(copy.text, next);
      if (unread.length) {
        // The copy stays where it is, for the version that can read all of it.
        setLeftCopies([]);
        return setPartJob({ doc: next, name: baseName(suggested), suggested, unread });
      }
      showJob(next, null, suggested);
      setLeftCopies([]);
      // Let go of the old copy only once this session has its own.
      if (autosave.enabled && (await autosave.flush())) await autosave.discard(copy.id);
    } catch (e) {
      showError(e instanceof Error ? e.message : String(e));
    }
  };
  const discardCopy = async (copy: LeftCopy) => {
    try {
      await autosave.discard(copy.id);
      setLeftCopies((list) => list.filter((c) => c.id !== copy.id));
    } catch (e) {
      showError(String(e));
    }
  };
  useEffect(() => onWindowClose(store.isDirty, () => setClosing(true)), [store]);
  const closeNow = () => closeWindow().catch((e) => showError(String(e)));

  // Deleting the point X/Y zero was picked on leaves zero where it was (holdZero); say so.
  const lastDoc = useRef(doc);
  useEffect(() => {
    const before = lastDoc.current;
    const was = before.stock?.xyZero;
    const now = doc.stock?.xyZero;
    lastDoc.current = doc;
    if (was?.kind !== 'point' || now?.kind !== 'xy' || doc.sketch.points[was.pointId]) return;
    const p = before.sketch.points[was.pointId];
    if (p?.x === now.x && p.y === now.y) setToast(`X/Y zero stays at ${zeroName(now, doc.units)}`);
  }, [doc]);

  // The arrow on the picked shape, in both views.
  const arrowShown =
    buildProfiles.length > 0 && tool === 'select' && !stockDraft && !offsetOpen && !closeOpen && !nodesOn && !pattern && !nesting && !inlayDraft && !tools.mode && !textDraft && !camPick && !facePick;
  const arrowBase = useMemo(() => (arrowShown && !build ? standsOn(doc, buildProfiles, model) : null), [arrowShown, build, doc, buildProfiles, model]);
  const buildFromArrow = (kind: StepKind, from: Pick<BuildTarget, 'd' | 'text'> = {}) => {
    if (settingUp()) return;
    closeBars();
    editSelection.current = null;
    setBuild({ stepId: null, kind, fromShape: true, onTop: arrowBase !== null, ...from });
  };
  /** The box around the picked shapes, in the sketch as drawn right now. */
  const arrowBox = (now: BilldDocument) => {
    const curves = [...selectedCurves].flatMap((id) => now.sketch.curves[id] ?? []).map((c) => resolveCurve(now.sketch, c));
    const lines = splitPicks.flatMap((r) => r.outer.polygon.map((a) => ({ id: '', layerId: '', kind: 'line' as const, a, b: a })));
    return boundsOf([...curves, ...lines]);
  };
  const shapeArrow = (now: BilldDocument, onFace: boolean, at: Vec, up: Vec, view: { w: number; h: number }) => {
    const go = previewStep?.step.go;
    const { top, bottom } = previewStep?.result ?? { top: null, bottom: null };
    const far = go?.kind === 'distance' ? go.d : top !== null && bottom !== null ? top - bottom : 0;
    const ids = [...selectedCurves];
    return (
      <ShapeArrow
        onFace={onFace}
        at={at}
        up={up}
        view={view}
        units={doc.units}
        sizes={sizeFieldsOf(selectionSize(now, ids))}
        of={ids.join()}
        state={build && buildState}
        length={previewStep && stepFace(previewStep.step) === 'bottom' ? -far : far}
        onSize={(field, text) => {
          const err = typeSize(doc, ids, field, text, lockSize || pickedTexts.length > 0, store.dispatch);
          if (err) showError(err);
          return err;
        }}
        onKind={(k) => (buildBar.current ? buildBar.current.setKind(k) : buildFromArrow(k))}
        onText={(text) => (buildBar.current ? buildBar.current.setText(text) : buildFromArrow('extrude', { text }))}
        onDrag={(mm) => (buildBar.current ? buildBar.current.dragTo(mm) : buildFromArrow(mm > 0 ? 'extrude' : 'cut', { d: Math.abs(mm) }))}
        onApply={() => buildBar.current?.apply()}
        onClose={() => setBuild(null)}
      />
    );
  };
  /** The shown lines and the box around each, kept until the sketch changes. */
  const lineBoxes = useRef<{ of: BilldDocument; lines: { curve: ResolvedCurve; box: Box }[] } | null>(null);
  const linesIn = (now: BilldDocument, area: Box, tol: number): ResolvedCurve[] => {
    if (lineBoxes.current?.of !== now) lineBoxes.current = { of: now, lines: visibleCurves(now).map((curve) => ({ curve, box: boundsOf([curve])! })) };
    const close = lineBoxes.current.lines.filter(({ box }) => box.minX <= area.maxX && box.maxX >= area.minX && box.minY <= area.maxY && box.maxY >= area.minY).map((l) => l.curve);
    const hit = new Set(curvesInBox(close, [area.minX, area.minY], [area.maxX, area.maxY], false, tol));
    return close.filter((c) => hit.has(c.id));
  };
  const arrow2d = (now: BilldDocument, cam: Camera2D, size: Size) => {
    const b = arrowBox(now);
    if (!b) return null;
    const [x, y] = worldToScreen(cam, size, b.maxX, b.maxY);
    const [left, bottom] = worldToScreen(cam, size, b.minX, b.minY);
    if (x < 0 || left > size.width || bottom < 0 || y > size.height) return null;
    // Clear of the other shapes, so they can still be clicked.
    const inWay = (px: Box) => {
      const area = boxOf(screenToWorld(cam, size, px.minX, px.maxY), screenToWorld(cam, size, px.maxX, px.minY));
      return linesIn(now, area, 1 / cam.scale).map((c) => {
        const box = boundsOf([c])!;
        return boxOf(worldToScreen(cam, size, box.minX, box.maxY), worldToScreen(cam, size, box.maxX, box.minY));
      });
    };
    const at = boxSpot({ minX: left, minY: y, maxX: x, maxY: bottom }, { w: size.width, h: size.height }, inWay);
    return shapeArrow(now, false, at, [0, -cam.scale], { w: size.width, h: size.height });
  };
  const arrow3d = (toScreen: (p: readonly [number, number, number]) => Vec, view: { w: number; h: number }) => {
    const b = arrowBox(doc);
    if (!b) return null;
    const mid = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2] as const;
    const z = (previewStep && previewStep.result[stepFace(previewStep.step)]) ?? arrowBase ?? 0;
    const at = toScreen([...mid, z]);
    const tip = toScreen([...mid, z + 1]);
    const side = toScreen([mid[0] + 1, mid[1], z]);
    let up: Vec = [tip[0] - at[0], tip[1] - at[1]];
    // Looking straight down there is no up to follow, so it goes up the screen.
    const flat = Math.hypot(side[0] - at[0], side[1] - at[1]);
    if (Math.hypot(...up) < 0.2 * flat) up = [0, -flat];
    return shapeArrow(doc, true, [at[0] - 16, at[1] - 26], up, view);
  };
  // Stock setup in 3D shows the whole board as soon as it has a size, and again for another board.
  const setupShown = stockDraft && view === '3d' && cam3d?.stock ? `${openId} ${addingBoard}` : null;
  useEffect(() => {
    if (setupShown) view3d.current?.home();
  }, [setupShown]);

  const home = () => (view === '2d' ? view2d.current?.home() : view3d.current?.home());

  // Set before the screen is drawn, so a key pressed the moment a dialog shows finds it open.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The bit library, Settings and the simulator cover the app: no drawing, deleting or undoing behind them.
      if (bitsOpen || settingsOpen || stl || simScreen) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const at = e.target;
      const typing = at instanceof HTMLTextAreaElement || (at instanceof HTMLInputElement && at.type !== 'checkbox');
      const file = mod && (key === 's' || key === 'o');
      if (typing && !file) return;
      // Nor may the job change behind an open Fusion import.
      if (fromFusion && !leftCopies.length && !closing) {
        if (file) e.preventDefault();
        if (e.key === 'Escape') setFusionFile(null);
        return;
      }
      if (partJob || closing || leftCopies.length || gcodeMenu || about || aiOpen || addinAt) {
        if (file) e.preventDefault();
        if (e.key === 'Escape') {
          setPartJob(null);
          setClosing(false);
          setGcodeMenu(false);
          setAbout(false);
          setAiOpen(false);
          setAddinAt(null);
        }
        return;
      }
      if (typing) {
        // Leaving the box sends what was typed in it, so it is in the file.
        at.blur();
        at.focus();
      }
      // Plain keys belong to the dropdown or checkbox they are pressed in; Esc still backs out.
      if (!mod && e.key !== 'Escape' && (at instanceof HTMLSelectElement || at instanceof HTMLInputElement)) return;
      // An Esc the build bar has already used.
      if (e.key === 'Escape' && e.defaultPrevented) return;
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
      } else if (mod && key === 't' && sections.has('trace')) {
        e.preventDefault();
        pictureInput.current?.click();
      } else if (mod && key === 'a') {
        e.preventDefault();
        selectAll();
      } else if (!mod && e.key === 'Home') {
        e.preventDefault();
        home();
      } else if (!mod && e.key === 'Escape' && textDraft) {
        setTextDraft(null);
      } else if (!mod && e.key === 'Escape' && cropping) {
        setCropping(false);
      } else if (!mod && e.key === 'Escape' && brush) {
        setBrush(null);
      } else if (!mod && e.key === 'Escape' && stockPick) {
        setStockPick(null);
      } else if (!mod && e.key === 'Escape' && inlayDraft) {
        if (inlayPick && inlayDraft.shapes.length > 0) setInlayPick(false);
        else setInlayDraft(null);
      } else if (!mod && e.key === 'Escape' && nodesOn) {
        if (nodes.size > 0) setNodes(new Set());
        else setNodesOn(false);
      } else if (!mod && e.key === 'Escape' && closeOpen) {
        setCloseOpen(false);
      } else if (!mod && e.key === 'Escape' && nesting) {
        setNestDraft(null);
      } else if (!mod && e.key === 'Escape' && tools.escape()) {
        e.preventDefault();
      } else if (!mod && e.key === 'Escape' && tpShapePick) {
        setTpShapePick(null);
      } else if (!mod && e.key === 'Escape' && offsetOpen) {
        setOffsetOpen(false);
      } else if (!mod && e.key === 'Escape' && centerPick) {
        setCenterPick(false);
      } else if (!mod && e.key === 'Escape' && pattern) {
        setPattern(null);
      } else if (!mod && e.key === 'Escape' && depthPick) {
        setDepthPick(null);
      } else if (!mod && e.key === 'Escape' && tabPick) {
        setTabPick(null);
      } else if (!mod && e.key === 'Escape' && facePick) {
        setFacePick(null);
      } else if (!mod && e.key === 'Escape' && build) {
        setBuild(null);
      } else if (!mod && e.key === 'Escape') {
        setSelection(new Set());
        setPickedRelief(null);
      } else if (!mod && !e.altKey && (e.key === 'Enter' || /^[0-9.]$/.test(e.key)) && !(at instanceof HTMLButtonElement) && document.querySelector('[data-keys]')) {
        // With a bar open, a number typed after clicking in the drawing goes in its box, and Enter applies it.
        if (e.key === 'Enter') {
          e.preventDefault();
          document.querySelector<HTMLButtonElement>('[data-keys="ok"]')?.click();
        } else {
          const box = document.querySelector<HTMLInputElement>('[data-keys="box"]');
          box?.focus();
          box?.select();
        }
      } else if (!mod && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        if (settingUp()) return;
        if (nodesOn) deleteNodes();
        else deleteSelection();
      } else if (!mod && !e.altKey && e.key.length === 1) {
        const t = TOOLS.find((x) => x.key?.toLowerCase() === key && toolShown(x, sections));
        if (!t) return;
        // Text opens a box ready to type in; the key itself isn't part of the text.
        e.preventDefault();
        pickTool(t.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Any new picture of the app is of this job, with these parts on.
  useEffect(() => setReportContext({ job: baseName(jobPath ?? suggestedPath ?? 'Untitled.billd'), build: TEST_BUILD, view: sim ? 'simulator' : view, sections: [...sections] }));

  /** Menu items of a section, while it can be used. */
  const only = (id: SectionId, ...items: MenuItem[]) => (sections.has(id) ? items : []);
  const ops = ALL_OPS.filter((op) => op !== 'vcarve' || sections.has('vcarve'));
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
        ...only('trace', { label: 'Trace picture…', shortcut: 'Ctrl+T', onSelect: () => pictureInput.current?.click() }),
        ...only('relief', { label: 'Import STL…', onSelect: () => void importStl() }),
        ...only('fusion', { label: 'Import from Fusion…', onSelect: () => void importFusion() }, { separator: true, label: '' }, { label: 'Install Fusion add-in…', onSelect: () => void installAddin() }),
        ...only('ai', { separator: true, label: '' }, { label: 'AI control…', onSelect: () => setAiOpen(true) }),
      ],
    },
    {
      label: 'Edit',
      items: [
        { label: 'Undo', shortcut: 'Ctrl+Z', disabled: !store.canUndo(), onSelect: store.undo },
        { label: 'Redo', shortcut: 'Ctrl+Y', disabled: !store.canRedo(), onSelect: store.redo },
        { separator: true, label: '' },
        { label: 'Select all', shortcut: 'Ctrl+A', onSelect: selectAll },
        { label: 'Delete', shortcut: 'Del', disabled: selectedCurves.size === 0 && !pickedRelief && !pickedToolpath(), onSelect: deleteSelection },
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
        ...only('variables', { label: 'Parameters', checked: tableOpen, onSelect: () => setTableOpen((o) => !o) }),
        { label: 'Side panel', checked: leftOpen, onSelect: () => setLeftOpen((o) => !o) },
        { label: 'CAM panel', checked: camOpen, onSelect: () => setCamOpen((o) => !o) },
      ],
    },
    {
      label: 'Sketch',
      items: [...GROUPS.filter((g) => g.id === 'draw' || g.id === 'edit' || g.id === 'size').flatMap((g) => g.tools).filter((t) => t.id !== 'close' && t.id !== 'table' && toolShown(t, sections)).map((t) => ({
        label: t.label,
        shortcut: t.key,
        checked: t.id === 'nodes' ? nodesOn : (tools.mode ?? tool) === t.id,
        onSelect: () => pickTool(t.id),
      })), ...only('nodes', { separator: true, label: '' }, { label: 'Close shapes…', checked: closeOpen, onSelect: openCloseShapes })],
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
        { label: 'Bit library…', onSelect: () => setBitsOpen({ toolpath: null }) },
        ...only('boards', { label: 'Add stock…', disabled: !doc.stock, onSelect: () => addBoard() }),
        ...only('sides', { label: 'Add part side…', disabled: !doc.stock || model.slabs.length === 0, onSelect: addSide }),
        ...only('nesting', { label: 'Nest…', checked: nesting, onSelect: () => (nesting ? setNestDraft(null) : openNest()) }),
        { separator: true, label: '' },
        ...only('vectors', ...ops.map((op) => ({ label: `${OP_NAMES[op]}…`, onSelect: () => void newToolpath(op) }))),
        ...only('inlays', { label: 'Inlay…', checked: inlayDraft?.id === null, onSelect: () => void openInlay(null) }),
        ...only('relief', ...CARVE_OPS.map((op) => ({ label: `${OP_NAMES[op]}…`, disabled: !doc.reliefs, onSelect: () => newCarving(op) }))),
        ...only('vectors', { separator: true, label: '' }),
        { label: 'Simulate', checked: !!sim, disabled: simBusy || !plan?.rows.some((r) => r.toolpath?.enabled), onSelect: () => void simulateJob() },
        ...only('simulator', { label: 'Simulate G-code file…', onSelect: () => void simulateFiles() }),
        { label: 'Save G-code…', disabled: !plan?.rows.some((r) => r.toolpath?.enabled), onSelect: () => void startSaveGcode() },
      ],
    },
    { label: 'Settings', onSelect: () => setSettingsOpen(true) },
    { label: 'Help', items: [{ label: 'Bugs and feedback…', shortcut: 'Ctrl+Shift+B', onSelect: openReport }, { separator: true, label: '' }, { label: 'About BilldCAM', onSelect: () => setAbout(true) }] },
  ];

  const toolInUse = textDraft ? 'text' : tools.mode ? tools.mode : nesting ? 'nest' : nodesOn ? 'nodes' : closeOpen ? 'close' : offsetOpen ? 'off' : pattern && !pattern.id ? 'pat' : inlayDraft?.id === null ? 'inlay' : build && !build.stepId ? (build.kind === 'extrude' ? 'ext' : build.kind) : tool;
  // A toolpath button stays lit while its first shape is being picked.
  const activeTools = new Set([toolInUse, ...(tableShown ? ['table'] : []), ...(tpShapePick?.startsWith(NEW_PICK) ? [tpShapePick.slice(NEW_PICK.length)] : [])]);

  return (
    <SectionsContext.Provider value={sections}>
    <BoxNamesContext.Provider value={boxNames}>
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
        fileName={baseName(jobPath ?? suggestedPath ?? 'Untitled.billd')}
        dirty={store.isDirty()}
        units={doc.units}
        sign={
          ai.on && (
            <button className="ai-sign" onClick={() => setAiOpen(true)}>
              AI on
            </button>
          )
        }
        onUnits={(units) => store.dispatch({ type: 'setUnits', units })}
      />
      {stockDraft ? (
        <StockBar
          stocks={draft?.doc.boards ?? []}
          open={draft ? activeBoard(draft.doc)?.id ?? null : null}
          openName={boardName}
          onOpen={setUpBoard}
          onAdd={sections.has('boards') ? () => addBoard() : null}
          view={view}
          onView={show}
        />
      ) : (
        <Toolbar active={activeTools} onTool={pickTool} view={view} onView={show} />
      )}
      <div className="main">
        {!stockDraft && <LeftPanel
          doc={doc}
          results={model.steps}
          editingStep={build?.stepId ?? null}
          onEditStep={(id) => (facePick ? pickStepFace(id) : editStep(id))}
          editingPattern={pattern?.id ?? null}
          onEditPattern={openPattern}
          tableOpen={tableShown}
          onTable={() => setTableOpen((o) => !o)}
          open={leftOpen}
          onToggle={() => setLeftOpen((o) => !o)}
          dispatch={store.dispatch}
          onError={showError}
          models={
            sections.has('relief') && <ReliefList
              doc={doc}
              stock={shownStock}
              picked={pickedRelief}
              onPick={setPickedRelief}
              onImport={() => void importStl()}
              dispatch={store.dispatch}
              onError={showError}
            />
          }
        />}
        <div className="center">
        <main
          className="canvas-area"
          onAuxClick={(e) => {
            // Double-click with the wheel: fit the view.
            if (e.button === 1 && e.detail === 2) home();
          }}
        >
          <div className="view" style={{ display: view === '2d' ? 'block' : 'none' }}>
            <SketchView2D
              doc={viewDoc}
              ref={view2d}
              tool={tool}
              options={options}
              onOptions={setOptions}
              selection={selection}
              regions={regions}
              ghost={ghost}
              preview={patternPreview}
              onPattern={sections.has('patterns') ? openPattern : undefined}
              ghostSolid={textDraft !== null}
              snapToGrid={snapToGrid}
              dragFrom={dragFrom}
              keepSizes={sections.has('dimensions')}
              onSelect={(ids) => {
                rowPickedLast.current = false;
                setSelection(offsetOpen ? wholeShapes(loops, selection, ids) : ids);
              }}
              dispatch={dispatchDrawing}
              onError={showError}
              onToolDone={toolDone}
              offsetMode={offsetOpen}
              onOffsetDrag={offsetDrag}
              picker={tools.picker}
              trial={sideDraft ?? tools.preview}
              free={tools.free}
              overlay={(shown, cam, size) => (
                <>
                <SketchMarks
                  doc={shown}
                  cam={cam}
                  size={size}
                  tools={tools}
                  selected={selectedCurves}
                  active={tool === 'select' && !offsetOpen && !build && tools.mode !== 'fil'}
                  onError={showError}
                />
                {view === '2d' && arrowShown && arrow2d(shown, cam, size)}
                </>
              )}
              onOffset={openOffset}
              onBuild={openBuild}
              boardLabels={
                stockDraft || nesting || inlayDraft || build || pattern || nodesOn || closeOpen || tools.mode
                  ? undefined
                  : { onOpen: (l) => openBoardSheet(l.board, l.sheet), move: (id, dx, dy, dropped) => moveBoardCommand(doc, id, dx, dy, dropped) }
              }
              toolpathItems={[
                ...(sections.has('vectors') ? ops.map((op) => ({ label: `${OP_NAMES[op]} toolpath…`, run: (picked: ReadonlySet<string>) => void newToolpath(op, picked) })) : []),
                ...(sections.has('inlays') ? [{ label: 'Inlay…', run: (picked: ReadonlySet<string>) => void openInlay(null, picked) }] : []),
              ]}
              onNodes={sections.has('nodes') ? openNodes : undefined}
              onCloseShapes={sections.has('nodes') ? openCloseShapes : undefined}
              onEditText={openText}
              markOpen={closeOpen && selectedCurves.size === 0 ? pickableIds : null}
              nodeMode={nodesOn ? { selected: nodes, onSelect: setNodes, run: editNodes } : null}
              picking={build !== null || pattern !== null || nesting}
              onPickPoint={facePick ? (p) => pickFace(faceAt(doc, p, buildIndex, depthSide)) : depthPick ? pickDepth : tabPick ? pickTab : undefined}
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
                  : trace?.cutOut && brush
                    ? { kind: 'brush', radius: (brush.size / 200) * Math.min(trace.width, trace.height), onStroke: (points) => trace.paint(brush.keep, points, (brush.size / 200) * Math.min(trace.width, trace.height)) }
                    : camPick
              }
              trace={trace ? { ...trace.overlay, under: trace.cutOut && brush ? trace.before : null } : null}
              relief={pickedRelief}
              onRelief={setPickedRelief}
            />
          </div>
          {seen3d && (
            <div className="view" style={{ display: view === '3d' ? 'block' : 'none' }}>
              <ModelView3D doc={sideDraft ?? previewDoc ?? doc} model={sideModel ?? shownModel} projection={projection} cam={cam3d} reliefs={reliefs3d} onZero={setZeroSpot} overlay={view === '3d' && arrowShown && !cam3d?.sim ? arrow3d : undefined} ref={view3d} />
            </div>
          )}
          {view === '2d' && tools.mode === 'con' && <ConstrainBar tools={tools} />}
          {view === '2d' && tools.mode === 'fil' && <CornerBar tools={tools} />}
          {view === '2d' && offsetOpen && (
            <OffsetBar
              doc={doc}
              distance={offsetDistance}
              side={offsetSide}
              onDistance={offsetDistance.setText}
              onSide={setOffsetSide}
              curveIds={selectedCurves}
              areaKeys={splitKeys}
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
          {pattern && (
            <PatternBar
              key={pattern.id ?? 'new'}
              doc={doc}
              id={pattern.id}
              curveIds={selectedCurves}
              picking={centerPick}
              onPicking={(on) => {
                if (on && view !== '2d') show('2d');
                setCenterPick(on);
              }}
              center={pickedCenter}
              onPreview={setPatternCmd}
              previewError={patternResult && !patternResult.ok ? patternResult.error : null}
              onClose={() => setPattern(null)}
              onApply={(cmd) => {
                const err = store.dispatch(cmd);
                if (err) return showError(err);
                setPattern(null);
                setSelection(new Set());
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
              onSide={setBuildSide}
              onState={setBuildState}
              ref={buildBar}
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
          {view === '2d' && !stockDraft && (
            <DepthControl mode={shownDepth} onMode={setDepthMode} levels={depthLevels} units={doc.units} under={depthSide === 'bottom'} />
          )}
          {view === '2d' && !stockDraft && !offsetOpen && !closeOpen && !nodesOn && !build && !pattern && !nesting && !inlayDraft && !tools.mode && !textDraft && tool === 'select' && selectedCurves.size > 0 && (
            <SelectionBar doc={doc} selection={selectedCurves} count={pickedCount} dragFrom={dragFrom} onDragFrom={(fx, fy) => setDragFrom({ fx, fy })} lock={lockSize} onLock={setLockSize} open={sections.has('nodes') ? openCount : 0} onCloseShapes={openCloseShapes} hasText={pickedTexts.length > 0} onEditText={pickedTexts.length === 1 && pickedCount === 1 ? () => openText(pickedTexts[0]!.id) : undefined} dispatch={store.dispatch} onError={showError} />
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
                    view3d.current?.setView((stockDraft ?? doc.stock)?.twoSided?.turn === 'frontBack' ? 'bottomFlipped' : 'bottom');
                  }}
                >
                  Bottom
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
        {tableShown && <ParameterTable doc={doc} plan={plan} dispatch={store.dispatch} onError={showError} onClose={() => setTableOpen(false)} />}
        </div>
        {textDraft && (
          <TextPanel
            key={textDraft.id ?? 'new'}
            units={doc.units}
            draft={textDraft}
            onChange={changeText}
            onPreview={previewText}
            onCancel={() => setTextDraft(null)}
            onOK={(cmd) => {
              const err = store.dispatch(cmd);
              if (err) return showError(err);
              rememberText(cmd.spec);
              setTextDraft(null);
              // Leave it picked, ready for a toolpath.
              const now = store.getDocument();
              setSelection(new Set((now.texts.find((t) => t.id === cmd.id) ?? now.texts[now.texts.length - 1])!.curves));
            }}
          />
        )}
        {trace && (
          <TracePanel
            units={doc.units}
            trace={trace}
            cleanUp={sections.has('clean')}
            cropping={cropping}
            onCropping={(on) => {
              if (on && view !== '2d') show('2d');
              if (on) setBrush(null);
              setCropping(on);
            }}
            brush={brush}
            onBrush={(b) => {
              if (b && view !== '2d') show('2d');
              if (b) setCropping(false);
              setBrush(b);
            }}
            onOpen={() => pictureInput.current?.click()}
            onTrace={finishTrace}
            onCancel={closeTrace}
          />
        )}
        <CamPanel
          key={jobCount}
          hidden={textDraft !== null || trace !== null || stockDraft !== null}
          doc={doc}
          plan={plan}
          open={camOpen}
          onToggle={() => setCamOpen((o) => !o)}
          onSetUpStock={openStockSetup}
          onInlay={(id) => void openInlay(id)}
          boards={boards}
          offBoards={offBoards}
          onOpenBoard={(id) => openBoardSheet(id, null)}
          onAddBoard={() => addBoard()}
          onAddSide={sections.has('sides') && model.slabs.length ? addSide : null}
          onSplitSheets={splitSheets}
          onNewToolpath={(op) => (isReliefOp(op) ? newCarving(op) : void newToolpath(op))}
          expanded={openToolpath}
          onExpand={setOpenToolpath}
          onEndEdit={endEdit}
          picked={pickedRow}
          morePicked={morePicked}
          onPickMore={pickMore}
          onPick={(key) => {
            setPickedRow(key);
            // Bill (12-28): Delete takes what was picked last, so a picked toolpath, never the shapes behind it.
            rowPickedLast.current = key !== null;
          }}
          dispatch={store.dispatch}
          onError={showError}
          tiles={tiles}
          simulating={!!sim}
          planning={planning}
          onStopPlanning={planner.cancel}
          onPlan={planner.resume}
          simProblems={simProblems}
          simBusy={simBusy}
          onSimulate={() => void simulateJob()}
          onSave={() => void startSaveGcode()}
          machine={machine}
          onMachine={(m) => {
            setMachine(m);
            saveMachine(m);
          }}
          bitCount={library.tools.length}
          onOpenBits={(toolpath) => setBitsOpen({ toolpath })}
          nestSetup={
            nestDraft && nestParts && (
              <NestPanel doc={doc} parts={nestParts.parts} draft={nestDraft} state={nestState} onDraft={setNestDraft} onOK={() => void applyLayout()} onCancel={() => setNestDraft(null)} />
            )
          }
          side={camSide}
          onSide={setCamSide}
          inlaySetup={
            inlayDraft && (
              <InlayPanel
                doc={doc}
                draft={inlayDraft}
                name={inlayDraft.name ?? (inlayJob?.id ? inlayJob.doc : doc).inlays?.find((n) => n.id === (inlayDraft.id ?? inlayJob?.id))?.name ?? ''}
                plug={inlayPlug}
                error={inlayJob?.error ?? null}
                warning={inlayWarning}
                ready={!!inlayJob?.id}
                picking={inlayPick}
                onPicking={(on) => {
                  if (on && view !== '2d') show('2d');
                  setInlayPick(on);
                }}
                onDraft={setInlayDraft}
                onDelete={() => {
                  const err = store.dispatch({ type: 'deleteInlay', id: inlayDraft.id! });
                  if (err) showError(err);
                  else setInlayDraft(null);
                }}
                onOK={applyInlay}
                onCancel={() => setInlayDraft(null)}
              />
            )
          }
          shapePick={tpShapePick}
          suggesting={suggesting}
          depthPick={depthPick}
          onDepthPick={(id) => {
            if (id) {
              setTpShapePick(null);
              setTabPick(null);
              tools.stop();
              if (view !== '2d') show('2d');
            }
            setDepthPick(id);
          }}
          tabPick={tabPick}
          onTabPick={(id) => {
            if (id) {
              setTpShapePick(null);
              setDepthPick(null);
              tools.stop();
              if (view !== '2d') show('2d');
            }
            setTabPick(id);
          }}
          onSuggesting={setSuggesting}
          pendingOp={tpShapePick?.startsWith(NEW_PICK) ? (tpShapePick.slice(NEW_PICK.length) as OpKind) : null}
          onShapePick={(id) => {
            if (id) {
              setDepthPick(null);
              setTabPick(null);
            }
            if (id && view !== '2d') show('2d');
            if (id) tools.stop();
            setTpShapePick(id);
          }}
          onSavedToBit={(toolId) => {
            const m = store.getDocument().stock?.material;
            const next = m && keepBit(library, m, toolId);
            if (next) keepLibrary(next);
            else showError('Saved in this job only: the library has a different bit under that name');
          }}
        />
        {stockDraft && (
          <StockPanel
            doc={doc}
            library={library}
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
            boardName={addingBoard ? boardName ?? newName : openId ? boardName ?? activeBoard(doc)!.name : null}
            onBoardName={setBoardName}
            sides={addingBoard ? sections.has('sides') && model.slabs.length > 0 : stockDraft.size.kind === 'side'}
            existing={!!doc.stock && !addingBoard && doc.boards?.length !== 1}
            onRemove={() => {
              const err = store.dispatch(openId ? { type: 'removeBoard', id: openId } : { type: 'clearStock' });
              if (err) showError(err);
              else closeStockSetup();
            }}
            onCancel={closeStockSetup}
            onOK={() => {
              const err = sendStock();
              if (err) return showError(err);
              closeStockSetup();
              // Nothing drawn yet: show the whole board to draw on.
              if (Object.keys(doc.sketch.curves).length === 0) setTimeout(() => view2d.current?.home(), 50);
            }}
          />
        )}
      </div>
      {simScreen && <SimScreen job={simScreen.job} units={doc.units} openFirst={simScreen.openFirst} onClose={() => setSimScreen(null)} />}
      {bitsOpen && (
        <BitLibraryScreen
          units={doc.units}
          library={library}
          job={doc.stock?.material ?? null}
          pickFor={doc.toolpaths.find((t) => t.id === bitsOpen.toolpath) ?? null}
          onCancel={() => setBitsOpen(null)}
          onSave={saveBits}
        />
      )}
      {leftCopies.length > 0 && <RecoveryDialog copies={leftCopies} onOpen={(c) => void openCopy(c)} onDiscard={(c) => void discardCopy(c)} onClose={() => setLeftCopies([])} />}
      {partJob && (
        <div className="modal-back">
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="part-title">
            <div id="part-title" className="strong">
              {partJob.name} has settings this version can’t read
            </div>
            <p>Left out if you open it:</p>
            <ul className="unread">
              {partJob.unread.map((u) => (
                <li key={u}>{u}</li>
              ))}
            </ul>
            <p>Parts can come out different. It opens as a copy; the file stays as it is.</p>
            <div className="modal-foot gap">
              <button
                className="btn"
                onClick={() => {
                  showJob(partJob.doc, null, partJob.suggested);
                  setPartJob(null);
                }}
              >
                Open a copy
              </button>
              <button className="btn pri" autoFocus onClick={() => setPartJob(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {closing && (
        <div className="modal-back">
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="closing-title">
            <div id="closing-title" className="strong">
              Save changes to {baseName(jobPath ?? suggestedPath ?? 'Untitled.billd')}?
            </div>
            <div className="modal-foot gap">
              <button className="btn" onClick={() => setClosing(false)}>
                Cancel
              </button>
              <button className="btn" onClick={() => void closeNow()}>
                Don’t save
              </button>
              <button
                className="btn pri"
                autoFocus
                onClick={() => {
                  setClosing(false);
                  void saveJob(false).then((saved) => (saved ? closeNow() : undefined));
                }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
      {stl && !stl.read && (
        <div className="modal-back">
          <div className="modal" role="status">
            Reading {stl.name}…
          </div>
        </div>
      )}
      {stl?.read && (
        <ImportStl
          units={doc.units}
          name={stl.name}
          mesh={stl.read.mesh}
          notes={stl.read.notes}
          onCancel={() => setStl(null)}
          onImport={(spec) => {
            // Worked out here: just after an edit, the plan still has the stock from before it.
            const on = stockDraft ? shownStock : resolveStock(doc, modelOnBoard(doc, camModel(doc)));
            const at = on && typeof on !== 'string' ? { x: (on.minX + on.maxX) / 2, y: (on.minY + on.maxY) / 2 } : { x: 0, y: 0 };
            const id = `R${doc.nextId}`;
            const err = store.dispatch({ type: 'addRelief', relief: { ...spec, ...at } });
            if (err) return showError(err);
            setStl(null);
            setTool('select');
            setSelection(new Set());
            setLeftOpen(true);
            setPickedRelief(id);
            setTimeout(() => view2d.current?.home(), 50);
          }}
        />
      )}
      {gcodeMenu && (
        <div className="modal-back" onClick={() => setGcodeMenu(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="gcode-title" onClick={(e) => e.stopPropagation()}>
            <div id="gcode-title" className="strong">
              Save G-code
            </div>
            {(doc.boards?.length ?? 0) > 1 && !savePicked ? (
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
            ) : null}
            {pickedToolpaths().some((t) => t.enabled) && (
              // Bill (12-30): only the toolpaths picked in the list (Ctrl or Shift picks more), any of the three ways.
              <label className="check">
                <input type="checkbox" checked={savePicked} onChange={(e) => setSavePicked(e.target.checked)} />
                Selected toolpaths only
              </label>
            )}
            {/* Bill (12-28): every ticked toolpath, three ways. */}
            <div className="gcode-ways">
              {machine.toolChange && (
                <button className="btn" onClick={() => void saveGcode('single', saveAll, savePicked)}>
                  One file, pauses to change bits
                </button>
              )}
              <button className="btn pri" autoFocus onClick={() => void saveGcode('perTool', saveAll, savePicked)}>
                One file per bit
              </button>
              <button className="btn" onClick={() => void saveGcode('perToolpath', saveAll, savePicked)}>
                One file per toolpath
              </button>
            </div>
            <div className="modal-foot gap">
              <button className="btn" onClick={() => setGcodeMenu(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Work left from last time comes first: opening it replaces the job. */}
      {fromFusion && !leftCopies.length && <FusionDialog doc={doc} from={fromFusion} stock={doc.stock ?? emptyStock(library)} onAdd={addFromFusion} onCancel={() => setFusionFile(null)} />}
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
      {settingsOpen && (
        <SettingsScreen
          settings={settings}
          onSettings={(next) => {
            setSettings(next);
            saveSettings(next);
            if (next.depth !== settings.depth) setDepthMode(next.depth);
          }}
          units={doc.units}
          onUnits={(units) => store.dispatch({ type: 'setUnits', units })}
          switched={switched}
          used={used}
          onSwitch={switchSections}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {aiOpen && sections.has('ai') && <AiDialog ai={ai} onClose={() => setAiOpen(false)} />}
      {about && (
        <div className="modal-back" onClick={() => setAbout(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="about-title" onClick={(e) => e.stopPropagation()}>
            <div id="about-title" className="brand big">
              Billd<span>CAM</span>
            </div>
            <div className="muted">Version {__APP_VERSION__} · {TEST_BUILD}</div>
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
    </BoxNamesContext.Provider>
    </SectionsContext.Provider>
  );
}
