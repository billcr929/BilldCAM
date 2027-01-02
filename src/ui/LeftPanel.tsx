import { useContext, useState, type ReactNode } from 'react';
import type { Command } from '../core/commands';
import type { BilldDocument, BuildStep, Layer, Pattern } from '../core/model';
import type { StepResult } from '../core/solid';
import { formatLength, type Units } from '../core/units';
import { Icon } from './icons';
import { SectionsContext } from './sections';
import { Variables } from './Variables';
import { livePlaces } from '../core/patterns';

interface Props {
  doc: BilldDocument;
  /** Worked-out values of each step, in the same order as doc.steps. */
  results: readonly StepResult[];
  /** The step open in the build bar. */
  editingStep: string | null;
  onEditStep(id: string): void;
  /** The pattern open in the pattern bar. */
  editingPattern: string | null;
  onEditPattern(id: string): void;
  tableOpen: boolean;
  onTable(): void;
  open: boolean;
  onToggle(): void;
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
  /** The list of 3D models. */
  models: ReactNode;
}

export function LeftPanel({ editingPattern, onEditPattern, tableOpen, onTable, doc, results, editingStep, onEditStep, open, onToggle, dispatch, onError, models }: Props) {
  const sections = useContext(SectionsContext);
  if (!open) {
    return (
      <aside className="rail rail-left" aria-label="Side panel (collapsed)">
        <button className="ib" onClick={onToggle} aria-label="Expand panel" title="Expand">
          <Icon name="right" width={2} />
        </button>
        <button className="ib" onClick={onToggle} aria-label="Layers" title="Layers">
          <Icon name="layers" />
        </button>
        {sections.has('variables') && (
          <button className="ib" onClick={onToggle} aria-label="Variables" title="Variables">
            <Icon name="vars" />
          </button>
        )}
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

      {sections.has('variables') && <Variables doc={doc} dispatch={dispatch} onError={onError} tableOpen={tableOpen} onTable={onTable} />}

      {doc.patterns.length > 0 && (
        <>
          <div className="sec-head sec-border">
            <span className="lbl">Patterns</span>
          </div>
          <ul className="layer-list" aria-label="Patterns">
            {doc.patterns.map((p) => (
              <PatternRow key={p.id} pattern={p} active={p.id === editingPattern} onEdit={() => onEditPattern(p.id)} dispatch={dispatch} onError={onError} />
            ))}
          </ul>
        </>
      )}

      <div className="sec-head sec-border">
        <span className="lbl">Features</span>
      </div>
      {doc.steps.length === 0 ? (
        <div className="empty">None</div>
      ) : (
        <ul className="layer-list" aria-label="Features">
          {doc.steps.map((s, i) => (
            <StepRow
              key={s.id}
              step={s}
              index={i}
              result={results[i]}
              units={doc.units}
              active={s.id === editingStep}
              onEdit={() => onEditStep(s.id)}
              dispatch={dispatch}
              onError={onError}
            />
          ))}
        </ul>
      )}
      {models}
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

/** How many shapes a pattern makes: "3 × 2", "8 around", and how many places are empty. */
function patternSize(p: Pattern): string {
  const l = p.layout;
  const all = l.kind === 'grid' ? l.cols * l.rows : l.count;
  const gone = all - 1 - livePlaces(p).length;
  return (l.kind === 'grid' ? `${l.cols} × ${l.rows}` : `${l.count} around`) + (gone ? `, ${gone} removed` : '');
}

function PatternRow({ pattern: p, active, onEdit, dispatch, onError }: { pattern: Pattern; active: boolean; onEdit(): void; dispatch: Props['dispatch']; onError: Props['onError'] }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(p.name);
  const send = (cmd: Command) => {
    const err = dispatch(cmd);
    if (err) onError(err);
  };
  const commit = () => {
    setEditing(false);
    if (draft.trim() && draft.trim() !== p.name) send({ type: 'renamePattern', id: p.id, name: draft });
  };
  return (
    <li className={'row layer-row step-row' + (active ? ' active' : '')} data-testid={`pattern-${p.name}`}>
      <Icon name="pat" size={16} color="#3B4450" />
      {editing ? (
        <input
          className="fld layer-name-input"
          autoFocus
          value={draft}
          aria-label="Pattern name"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') setEditing(false);
          }}
        />
      ) : (
        <button
          className="layer-name"
          onClick={onEdit}
          onDoubleClick={() => {
            setDraft(p.name);
            setEditing(true);
          }}
          aria-current={active}
        >
          <span className="step-name">{p.name}</span>
          <span className="step-size">{patternSize(p)}</span>
        </button>
      )}
      <button className="ib hover-only" onClick={() => send({ type: 'deletePattern', id: p.id, keep: false })} aria-label={`Delete ${p.name}`}>
        <Icon name="trash" size={14} color="#8A929C" />
      </button>
    </li>
  );
}

/** The size shown beside a step: an extrude's height, or a cut's depth. */
function stepSize(r: StepResult | undefined, units: Units): string {
  if (!r || r.top === null || r.bottom === null) return '';
  return formatLength(r.top - r.bottom, units);
}

function StepRow(props: {
  step: BuildStep;
  index: number;
  result: StepResult | undefined;
  units: Units;
  active: boolean;
  onEdit(): void;
  dispatch: Props['dispatch'];
  onError: Props['onError'];
}) {
  const { step, index, result, units, active, onEdit, dispatch, onError } = props;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(step.name);
  const [dropHere, setDropHere] = useState(false);
  const error = result?.error ?? null;
  const send = (cmd: Command) => {
    const err = dispatch(cmd);
    if (err) onError(err);
  };
  const commit = () => {
    setEditing(false);
    if (draft.trim() && draft.trim() !== step.name) send({ type: 'renameStep', id: step.id, name: draft });
  };
  const icon = step.kind === 'extrude' ? 'ext' : step.kind === 'cut' ? 'cut' : 'carve';

  return (
    <li
      className={'row layer-row step-row' + (active ? ' active' : '') + (dropHere ? ' drop' : '') + (error ? ' bad' : '') + (step.enabled ? '' : ' off')}
      data-testid={`step-${step.name}`}
      draggable={!editing}
      title={error ?? undefined}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/x-billd-step', step.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('text/x-billd-step')) return;
        e.preventDefault();
        setDropHere(true);
      }}
      onDragLeave={() => setDropHere(false)}
      onDrop={(e) => {
        setDropHere(false);
        const id = e.dataTransfer.getData('text/x-billd-step');
        if (id && id !== step.id) send({ type: 'moveStep', id, toIndex: index });
      }}
    >
      <button
        className="ib"
        onClick={() => send({ type: 'setStepEnabled', id: step.id, enabled: !step.enabled })}
        aria-label={`${step.enabled ? 'Turn off' : 'Turn on'} ${step.name}`}
        aria-pressed={!step.enabled}
      >
        <Icon name={step.enabled ? 'eye' : 'eyeOff'} color={step.enabled ? '#3B4450' : '#A3AAB3'} />
      </button>
      <Icon name={icon} size={16} color={error ? '#B4532A' : '#3B4450'} />
      {editing ? (
        <input
          className="fld layer-name-input"
          autoFocus
          value={draft}
          aria-label="Feature name"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') {
              setDraft(step.name);
              setEditing(false);
            }
          }}
        />
      ) : (
        <button
          className="layer-name"
          onClick={onEdit}
          onDoubleClick={() => {
            setDraft(step.name);
            setEditing(true);
          }}
          aria-current={active}
        >
          <span className="step-name">{step.name}</span>
          {error ? <span className="step-error">{error}</span> : <span className="step-size">{step.side === 'bottom' ? `Bottom ${stepSize(result, units)}` : stepSize(result, units)}</span>}
        </button>
      )}
      <button className="ib hover-only" onClick={() => send({ type: 'deleteStep', id: step.id })} aria-label={`Delete ${step.name}`}>
        <Icon name="trash" size={14} color="#8A929C" />
      </button>
    </li>
  );
}
