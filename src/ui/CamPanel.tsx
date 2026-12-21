import { Icon } from './icons';

interface Props {
  open: boolean;
  onToggle(): void;
}

// The permanent CAM side panel. Stock setup arrives in stage 5 with the first cuts.
export function CamPanel({ open, onToggle }: Props) {
  if (!open) {
    return (
      <aside className="rail rail-right" aria-label="CAM panel (collapsed)">
        <button className="ib" onClick={onToggle} aria-label="Expand CAM panel" title="Expand">
          <Icon name="left" width={2} />
        </button>
        <span className="rail-title">CAM</span>
      </aside>
    );
  }
  return (
    <aside className="panel panel-right" aria-label="CAM panel">
      <div className="cam-head">
        <span className="cam-title">CAM</span>
        <button className="ib" onClick={onToggle} aria-label="Collapse CAM panel" title="Collapse">
          <Icon name="right" width={2} />
        </button>
      </div>
      <div className="sec-head">
        <span className="lbl">Stock</span>
      </div>
      <div className="card stock-card">
        <div>
          <div className="strong">Not set</div>
        </div>
        <button className="btn small" disabled>
          Set up
        </button>
      </div>
      <div className="sec-head">
        <span className="lbl">Toolpaths</span>
      </div>
      <div className="cam-body">
        <div className="empty">None</div>
      </div>
      <div className="cam-foot">
        <span className="grow muted">Total 0:00</span>
        <button className="btn" disabled>
          Simulate
        </button>
        <button className="btn pri" disabled>
          Save G-code
        </button>
      </div>
    </aside>
  );
}
