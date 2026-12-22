import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyCommand, type Command } from '../core/commands';
import { profilesFromSelection, selectionFromProfiles } from '../core/picks';
import { buildModel, depthLayers, faceAt, topView } from '../core/solid';
import type { Level, StepKind } from '../core/model';
import type { DepthMode } from '../views/depthColors';
import { BuildBar, type BuildTarget, type FaceSlot } from './BuildBar';
import { DepthControl } from './DepthControl';
import { findLoops, findRegions } from '../core/regions';
import { pickableCurves } from '../core/sketchQuery';
import { AREA } from '../views/SketchView2D';
import { DEFAULT_OPTIONS, isDrawTool, type ToolId, type ToolOptions } from '../views/tools';
import { ModelView3D, type Projection, type View3DHandle } from '../views/ModelView3D';
import { SketchView2D, type ViewHandle } from '../views/SketchView2D';
import { CamPanel } from './CamPanel';
import { Icon } from './icons';
import { LeftPanel } from './LeftPanel';
import { IMPORT_ACCEPT, importCommand } from './importFile';
import { SketchMarks } from './SketchMarks';
import { ConstrainBar, CornerBar } from './SketchToolBars';
import { useSketchTools } from './useSketchTools';
import { OffsetBar, type Side } from './OffsetBar';
import { distToCurve, resolveCurve } from '../core/sketchQuery';
import { pointInPolygon } from '../core/regions';
import { formatLength } from '../core/units';
import type { Vec } from '../core/geometry';
import { SelectionBar } from './SelectionBar';
import type { AddCurves } from '../core/sketchCommands';
import { MenuBar, type Menu } from './MenuBar';
import { ENABLED_TOOLS, TOOLS, Toolbar, type ViewMode } from './Toolbar';
import { useDocument, useStore } from './useStore';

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

  const showError = useCallback((message: string) => setToast(message), []);
  const tools = useSketchTools({ doc, store, regions, onMessage: showError });

  // The model, and the model with the step being built or the corners being tried, shown in both views until OK.
  const model = useMemo(() => buildModel(doc), [doc]);
  const previewDoc = useMemo(() => {
    if (!buildPreview) return tools.preview;
    const r = applyCommand(doc, buildPreview);
    return r.ok ? r.doc : null;
  }, [doc, buildPreview, tools.preview]);
  const shownModel = useMemo(() => (previewDoc ? buildModel(previewDoc) : model), [previewDoc, model]);
  const previewError = useMemo(() => {
    if (!previewDoc || !buildPreview) return null;
    const id = buildPreview.type === 'updateStep' ? buildPreview.id : previewDoc.steps[previewDoc.steps.length - 1]?.id;
    return shownModel.steps.find((r) => r.id === id)?.error ?? null;
  }, [previewDoc, buildPreview, shownModel]);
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
    tools.stop();
    setOffsetOpen(false);
    setTool('select');
    editSelection.current = null;
    setBuild({ stepId: null, kind });
  };
  const editStep = (id: string) => {
    const step = doc.steps.find((s) => s.id === id);
    if (!step) return;
    tools.stop();
    setOffsetOpen(false);
    setTool('select');
    const sel = selectionFromProfiles(step.profiles, loops);
    editSelection.current = sel;
    setSelection(sel);
    setBuild({ stepId: id, kind: step.kind });
  };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(t);
  }, [toast]);

  const pickTool = (id: string) => {
    if (id === 'ext' || id === 'cut' || id === 'carve') {
      if (build && !build.stepId && build.kind === (id === 'ext' ? 'extrude' : id)) return setBuild(null);
      return openBuild(id === 'ext' ? 'extrude' : id);
    }
    setBuild(null);
    if (id === 'dim' || id === 'con' || id === 'fil') {
      if (tools.mode === id) return tools.stop();
      setOffsetOpen(false);
      setTool('select');
      tools.start(id, selectedCurves);
      setSelection(new Set());
      if (view !== '2d') show('2d');
      return;
    }
    tools.stop();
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
    if (tools.open) {
      tools.send({ type: 'deleteConstraints', ids: [tools.open] });
      return;
    }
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

  // For the browser tests: show a known area so they can click at known spots.
  useEffect(() => {
    const w = window as unknown as { billdcam?: Record<string, unknown> };
    if (w.billdcam) w.billdcam.fitView = (minX: number, minY: number, maxX: number, maxY: number) => view2d.current?.fit(minX, minY, maxX, maxY);
  }, []);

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
      } else if (mod && key === 'i') {
        e.preventDefault();
        importInput.current?.click();
      } else if (mod && key === 'a') {
        e.preventDefault();
        selectAll();
      } else if (!mod && e.key === 'Home') {
        e.preventDefault();
        home();
      } else if (!mod && e.key === 'Escape' && tools.escape()) {
        e.preventDefault();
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
        { label: 'New', shortcut: 'Ctrl+N', disabled: true },
        { label: 'Open…', shortcut: 'Ctrl+O', disabled: true },
        { label: 'Save', shortcut: 'Ctrl+S', disabled: true },
        { label: 'Save as…', disabled: true },
        { separator: true, label: '' },
        { label: 'Import SVG or DXF…', shortcut: 'Ctrl+I', onSelect: () => importInput.current?.click() },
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
      items: TOOLS.filter((t) => t.id !== 'select' && t.id !== 'ext' && t.id !== 'cut' && t.id !== 'carve').map((t) => ({
        label: t.label,
        shortcut: t.key,
        checked: (tools.mode ?? tool) === t.id,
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
        fileName="Untitled.billd"
        dirty={store.isDirty()}
        units={doc.units}
        onUnits={(units) => store.dispatch({ type: 'setUnits', units })}
      />
      <Toolbar tool={tools.mode ? tools.mode : offsetOpen ? 'off' : build && !build.stepId ? (build.kind === 'extrude' ? 'ext' : build.kind) : tool} onTool={pickTool} view={view} camOpen={camOpen} onView={show} onToggleCam={() => setCamOpen((o) => !o)} />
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
              picker={tools.picker}
              trial={tools.preview}
              free={tools.free}
              overlay={(shown, cam, size) => (
                <SketchMarks
                  doc={shown}
                  cam={cam}
                  size={size}
                  tools={tools}
                  selected={selectedCurves}
                  active={tool === 'select' && !offsetOpen && !build && tools.mode !== 'fil'}
                  onError={showError}
                />
              )}
              onOffset={() => {
                setTool('select');
                setBuild(null);
                setOffsetOpen(true);
              }}
              onBuild={openBuild}
              picking={build !== null}
              onPickPoint={facePick ? (p) => pickFace(faceAt(doc, p, buildIndex)) : undefined}
              depth={shownDepth === 'off' ? null : { mode: shownDepth, levels: depthLevels, layers: depthPaint }}
            />
          </div>
          {seen3d && (
            <div className="view" style={{ display: view === '3d' ? 'block' : 'none' }}>
              <ModelView3D doc={previewDoc ?? doc} model={shownModel} projection={projection} ref={view3d} />
            </div>
          )}
          {view === '2d' && tools.mode === 'con' && <ConstrainBar tools={tools} />}
          {view === '2d' && tools.mode === 'fil' && <CornerBar tools={tools} />}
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
          {view === '2d' && !offsetOpen && !build && !tools.mode && tool === 'select' && selectedCurves.size > 0 && (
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
        <CamPanel open={camOpen} onToggle={() => setCamOpen((o) => !o)} />
      </div>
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
