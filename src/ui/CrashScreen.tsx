// Shown instead of an empty window when drawing the app fails. The job itself
// is still in the store, so it can be saved. Nothing here touches the autosave
// copy: it is offered at the next start.

import { Component, type ReactNode } from 'react';
import { FILE_EXTENSION, serializeDocument } from '../core/file';
import type { DocumentStore } from '../core/store';
import { noteError, openReport } from './report';
import { askSavePath, saveTo } from './platform';

interface Props {
  store: DocumentStore;
  children: ReactNode;
}
interface State {
  error: string | null;
  note: string;
}

export class CrashScreen extends Component<Props, State> {
  override state: State = { error: null, note: '' };

  static getDerivedStateFromError(e: unknown): Partial<State> {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  override componentDidCatch(e: unknown) {
    noteError(e);
  }

  /** Always asks where: the job may be what went wrong, so it never goes over the user's file by itself. */
  private save = async () => {
    try {
      const path = await askSavePath(`job recovered.${FILE_EXTENSION}`, { name: 'BilldCAM job', extensions: [FILE_EXTENSION] });
      if (!path) return;
      await saveTo(path, serializeDocument(this.props.store.getDocument()));
      this.setState({ note: 'Saved' });
    } catch (e) {
      this.setState({ note: e instanceof Error ? e.message : String(e) });
    }
  };

  override render() {
    const { error, note } = this.state;
    if (error === null) return this.props.children;
    return (
      <div className="modal-back">
        <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="crash-title">
          <div id="crash-title" className="strong">
            BilldCAM stopped working
          </div>
          <p>{error}</p>
          {note && <p role="status">{note}</p>}
          <div className="modal-foot gap">
            <button className="btn" onClick={openReport}>
              Report a bug…
            </button>
            <button className="btn" onClick={() => void this.save()}>
              Save a copy…
            </button>
            <button className="btn pri" autoFocus onClick={() => window.location.reload()}>
              Restart
            </button>
          </div>
        </div>
      </div>
    );
  }
}
