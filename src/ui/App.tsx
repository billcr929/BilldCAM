import { useEffect, useRef, useState } from 'react';
import { ModelView3D, type View3DHandle } from '../views/ModelView3D';
import { SketchView2D, type ViewHandle } from '../views/SketchView2D';
import { CamPanel } from './CamPanel';
import { Icon } from './icons';
import { LeftPanel } from './LeftPanel';
import { MenuBar, type Menu } from './MenuBar';
import { TOOLS, Toolbar, type ViewMode } from './Toolbar';
import { useDocument, useStore } from './useStore';

declare const __APP_VERSION__: string;

export function App() {
  const store = useStore();
  const doc = useDocument();

  // View state: how things are shown on screen. Not part of the model, not saved in the job.
  const [view, setView] = useState<ViewMode>('2d');
  const [leftOpen, setLeftOpen] = useState(true);
  const [camOpen, setCamOpen] = useState(true);
  const [seen3d, setSeen3d] = useState(false);
  const [about, setAbout] = useState(false);
  const view2d = useRef<ViewHandle>(null);
  const view3d = useRef<View3DHandle>(null);

  const show = (v: ViewMode) => {
    setView(v);
    if (v === '3d') setSeen3d(true);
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
      } else if (!mod && e.key === 'Home') {
        e.preventDefault();
        home();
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
      ],
    },
    {
      label: 'Edit',
      items: [
        { label: 'Undo', shortcut: 'Ctrl+Z', disabled: !store.canUndo(), onSelect: store.undo },
        { label: 'Redo', shortcut: 'Ctrl+Y', disabled: !store.canRedo(), onSelect: store.redo },
      ],
    },
    {
      label: 'View',
      items: [
        { label: '2D', checked: view === '2d', onSelect: () => show('2d') },
        { label: '3D', checked: view === '3d', onSelect: () => show('3d') },
        { label: 'Home view', shortcut: 'Home', onSelect: home },
        { separator: true, label: '' },
        { label: 'Side panel', checked: leftOpen, onSelect: () => setLeftOpen((o) => !o) },
        { label: 'CAM panel', checked: camOpen, onSelect: () => setCamOpen((o) => !o) },
      ],
    },
    {
      label: 'Sketch',
      items: TOOLS.filter((t) => t.id !== 'select').map((t) => ({ label: t.label, disabled: true })),
    },
    { label: 'Help', items: [{ label: 'About BilldCAM', onSelect: () => setAbout(true) }] },
  ];

  return (
    <div className="app">
      <MenuBar
        menus={menus}
        fileName="Untitled.billd"
        dirty={store.isDirty()}
        units={doc.units}
        onUnits={(units) => store.dispatch({ type: 'setUnits', units })}
      />
      <Toolbar tool="select" view={view} camOpen={camOpen} onView={show} onToggleCam={() => setCamOpen((o) => !o)} />
      <div className="main">
        <LeftPanel doc={doc} open={leftOpen} onToggle={() => setLeftOpen((o) => !o)} dispatch={store.dispatch} />
        <main className="canvas-area">
          <div className="view" style={{ display: view === '2d' ? 'block' : 'none' }}>
            <SketchView2D doc={doc} ref={view2d} />
          </div>
          {seen3d && (
            <div className="view" style={{ display: view === '3d' ? 'block' : 'none' }}>
              <ModelView3D doc={doc} ref={view3d} />
            </div>
          )}
          <div className="view-buttons">
            {view === '3d' && (
              <>
                <button className="btn small" onClick={() => view3d.current?.setView('top')}>
                  Top
                </button>
                <button className="btn small" onClick={() => view3d.current?.setView('front')}>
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
