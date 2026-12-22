import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './ui/styles.css';
import { DocumentStore } from './core/store';
import { App } from './ui/App';
import { Autosaver } from './ui/autosave';
import { autosaveBackend } from './ui/platform';
import { StoreContext } from './ui/useStore';

const store = new DocumentStore();
const autosave = new Autosaver(store, autosaveBackend());

// Read-only look at the current job, for the browser tests.
(window as unknown as { billdcam: { getDocument(): unknown } }).billdcam = { getDocument: store.getDocument };

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <StoreContext.Provider value={store}>
      <App autosave={autosave} />
    </StoreContext.Provider>
  </StrictMode>,
);
