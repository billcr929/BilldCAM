import { useState } from 'react';
import type { Command } from '../core/commands';
import type { BilldDocument, Layer } from '../core/model';
import { Icon } from './icons';

interface Props {
  doc: BilldDocument;
  open: boolean;
  onToggle(): void;
  dispatch(cmd: Command): string | null;
}

export function LeftPanel({ doc, open, onToggle, dispatch }: Props) {
  if (!open) {
    return (
      <aside className="rail rail-left" aria-label="Side panel (collapsed)">
        <button className="ib" onClick={onToggle} aria-label="Expand panel" title="Expand">
          <Icon name="right" width={2} />
        </button>
        <button className="ib" onClick={onToggle} aria-label="Layers" title="Layers">
          <Icon name="layers" />
        </button>
        <button className="ib" onClick={onToggle} aria-label="Variables" title="Variables">
          <Icon name="vars" />
        </button>
        <button className="ib" onClick={onToggle} aria-label="Features" title="Features">
          <Icon name="feats" />
        </button>
      </aside>
    );
  }

  return (
    <aside className="panel panel-left" aria-label="Side panel">
      <div className="sec-head">
        <span className="lbl">Layers</span>
        <div className="sec-actions">
          <button className="ib" onClick={() => dispatch({ type: 'addLayer' })} aria-label="Add layer" title="Add layer">
            <Icon name="plus" width={2} />
          </button>
          <button className="ib" onClick={onToggle} aria-label="Collapse panel" title="Collapse">
            <Icon name="left" width={2} />
          </button>
        </div>
      </div>
      <ul className="layer-list" aria-label="Layers">
        {doc.layers.map((l) => (
          <LayerRow key={l.id} layer={l} active={l.id === doc.activeLayerId} only={doc.layers.length === 1} dispatch={dispatch} />
        ))}
      </ul>

      <div className="sec-head sec-border">
        <span className="lbl">Variables</span>
        <button className="ib" disabled aria-label="Add variable">
          <Icon name="plus" width={2} />
        </button>
      </div>
      <div className="empty">None</div>

      <div className="sec-head sec-border">
        <span className="lbl">Features</span>
      </div>
      <div className="empty">None</div>
    </aside>
  );
}

function LayerRow({ layer, active, only, dispatch }: { layer: Layer; active: boolean; only: boolean; dispatch: Props['dispatch'] }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(layer.name);

  const commit = () => {
    setEditing(false);
    if (draft.trim() && draft.trim() !== layer.name) dispatch({ type: 'renameLayer', id: layer.id, name: draft });
  };

  return (
    <li className={'row layer-row' + (active ? ' active' : '')} data-testid={`layer-${layer.id}`}>
      <button
        className="ib"
        onClick={() => dispatch({ type: 'setLayerVisible', id: layer.id, visible: !layer.visible })}
        aria-label={`${layer.visible ? 'Hide' : 'Show'} ${layer.name}`}
        aria-pressed={!layer.visible}
      >
        <Icon name={layer.visible ? 'eye' : 'eyeOff'} color={layer.visible ? '#3B4450' : '#A3AAB3'} />
      </button>
      <label className="swatch" style={{ background: layer.color }} title="Colour">
        <input
          type="color"
          value={layer.color.toLowerCase()}
          aria-label={`Colour of ${layer.name}`}
          onChange={(e) => dispatch({ type: 'setLayerColor', id: layer.id, color: e.target.value })}
        />
      </label>
      {editing ? (
        <input
          className="fld layer-name-input"
          autoFocus
          value={draft}
          aria-label="Layer name"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') {
              setDraft(layer.name);
              setEditing(false);
            }
          }}
        />
      ) : (
        <button
          className="layer-name"
          style={{ color: layer.visible ? undefined : '#8A929C' }}
          onClick={() => dispatch({ type: 'setActiveLayer', id: layer.id })}
          onDoubleClick={() => {
            setDraft(layer.name);
            setEditing(true);
          }}
          aria-current={active}
          title="Double-click to rename"
        >
          {layer.name}
        </button>
      )}
      <button
        className={'ib' + (layer.locked ? ' locked' : ' hover-only')}
        onClick={() => dispatch({ type: 'setLayerLocked', id: layer.id, locked: !layer.locked })}
        aria-label={`${layer.locked ? 'Unlock' : 'Lock'} ${layer.name}`}
        aria-pressed={layer.locked}
      >
        <Icon name={layer.locked ? 'lock' : 'unlock'} size={14} color={layer.locked ? '#3B4450' : '#8A929C'} />
      </button>
      <button
        className="ib hover-only"
        disabled={only}
        onClick={() => dispatch({ type: 'removeLayer', id: layer.id })}
        aria-label={`Delete ${layer.name}`}
      >
        <Icon name="trash" size={14} color="#8A929C" />
      </button>
    </li>
  );
}
