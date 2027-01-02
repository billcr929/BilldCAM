import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './ui/styles.css';
import solverUrl from '@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url';
import { loadSolver, solverReady } from './core/solver';
import { createDocument } from './core/model';
import { DocumentStore } from './core/store';
import { App } from './ui/App';
import { Autosaver } from './ui/autosave';
import { CrashScreen } from './ui/CrashScreen';
import { ReportDialog } from './ui/ReportDialog';
import { autosaveBackend } from './ui/platform';
import { loadSettings } from './ui/settings';
import { StoreContext } from './ui/useStore';

const store = new DocumentStore(createDocument(loadSettings().units));
// Drawing works without it; dimensions and constraints say so if it didn't load.
void loadSolver(solverUrl).catch((e: unknown) => console.error('Constraint solver did not load', e));
const autosave = new Autosaver(store, autosaveBackend());

// Read-only look at the current job, for the browser tests.
(window as unknown as { billdcam: { getDocument(): unknown; solverReady(): boolean } }).billdcam = { getDocument: store.getDocument, solverReady };

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <StoreContext.Provider value={store}>
      <CrashScreen store={store}>
        <App autosave={autosave} />
      </CrashScreen>
      {/* Outside the crash screen, so a crash can be reported too. */}
      <ReportDialog />
    </StoreContext.Provider>
  </StrictMode>,
);
