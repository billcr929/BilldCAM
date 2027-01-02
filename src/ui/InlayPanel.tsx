// Inlay settings, in the CAM side panel like stock setup. They are all there is
// to an inlay: the plug, its stock and both halves' toolpaths follow from them.
// What they give shows on the canvas straight away and goes into the job on OK.

import type { Command } from '../core/commands';
import { halfName } from '../core/inlayCommands';
import type { BilldDocument, Inlay } from '../core/model';
import { formatLength, type Units } from '../core/units';
import { above, LengthField, notBelow, Seg, TextField } from './fields';

export const KIND_NAMES: Record<Inlay['kind'], string> = { v: 'V-carve', straight: 'Straight' };

export interface InlayDraft extends Omit<Inlay, 'id' | 'name'> {
  /** The inlay being edited, or null for a new one. */
  readonly id: string | null;
  /** Null until typed: a new inlay is numbered. */
  readonly name: string | null;
  /** Thickness of the plug's stock, mm; NaN until known. */
  readonly thickness: number;
}

const DEFAULTS: Record<Units, Record<Inlay['kind'], Pick<Inlay, 'pocketDepth' | 'glueGap' | 'sawGap' | 'clearance'>>> = {
  in: {
    v: { pocketDepth: 5.08, glueGap: 0.508, sawGap: 2.54, clearance: 0.127 },
    straight: { pocketDepth: 6.35, glueGap: 0.508, sawGap: 2.54, clearance: 0.127 },
  },
  mm: {
    v: { pocketDepth: 5, glueGap: 0.5, sawGap: 2.5, clearance: 0.1 },
    straight: { pocketDepth: 6, glueGap: 0.5, sawGap: 2.5, clearance: 0.1 },
  },
};

export const newInlay = (units: Units, shapes: readonly string[], thickness: number): InlayDraft => ({ id: null, name: null, kind: 'v', shapes, thickness, ...DEFAULTS[units].v });

export function inlayCommand({ id, name, kind, thickness, ...lengths }: InlayDraft): Command {
  if (id === null) return { type: 'addInlay', kind, thickness, ...lengths, ...(name !== null ? { name } : {}) };
  return { type: 'updateInlay', id, patch: { ...lengths, thickness, ...(name !== null ? { name } : {}) } };
}

interface Props {
  doc: BilldDocument;
  draft: InlayDraft;
  /** The name shown while none is typed. */
  name: string;
  /** What the plug's stock works out to, mm. */
  plug: { readonly w: number; readonly l: number } | null;
  /** Why it can't be done as it stands; null when it can, or while something is still to be entered. */
  error: string | null;
  /** Something that keeps one of the halves from being cut, though the inlay itself is fine. */
  warning: string | null;
  ready: boolean;
  picking: boolean;
  onPicking(on: boolean): void;
  onDraft(d: InlayDraft): void;
  onDelete(): void;
  onOK(): void;
  onCancel(): void;
}

export function InlayPanel({ doc, draft, name, plug, error, warning, ready, picking, onPicking, onDraft, onDelete, onOK, onCancel }: Props) {
  const u = doc.units;
  const set = (patch: Partial<InlayDraft>) => onDraft({ ...draft, ...patch });
  const straight = draft.kind === 'straight';
  const length = (label: string, key: 'pocketDepth' | 'glueGap' | 'sawGap' | 'clearance' | 'thickness', zero = false) => (
    <div className="form-row">
      <span className="form-label">{label}</span>
      <LengthField label={label} mm={draft[key]} units={u} accept={zero ? notBelow : above} onValue={(v) => set({ [key]: v })} />
    </div>
  );
  const count = draft.shapes.length;
  return (
    <div className="stock-panel" role="group" aria-label="Inlay">
      <div className="form board-name">
        <div className="form-row">
          <span className="form-label">Name</span>
          <TextField label="Inlay name" value={name} onValue={(v) => set({ name: v })} />
        </div>
        <div className="form-row">
          <span className="form-label">Type</span>
          {draft.id === null ? (
            <Seg
              label="Inlay type"
              value={draft.kind}
              options={[
                ['v', KIND_NAMES.v],
                ['straight', KIND_NAMES.straight],
              ]}
              onChange={(kind) => {
                const usual = DEFAULTS[u];
                set({ kind, ...(draft.pocketDepth === usual[draft.kind].pocketDepth ? { pocketDepth: usual[kind].pocketDepth } : {}) });
              }}
            />
          ) : (
            <span className="grow">{KIND_NAMES[draft.kind]}</span>
          )}
        </div>
        <div className="form-row">
          <span className="form-label">Shapes</span>
          <span className="grow">{count === 0 ? 'None picked' : count === 1 ? '1 shape' : `${count} shapes`}</span>
          <button className={'btn small face-pick' + (picking ? ' on' : '')} aria-pressed={picking} onClick={() => onPicking(!picking)}>
            Pick shapes
          </button>
        </div>
      </div>
      <div className="sec-head">
        <span className="lbl">Fit</span>
      </div>
      <div className="form">
        {length('Pocket depth', 'pocketDepth')}
        {straight ? (
          length('Clearance', 'clearance', true)
        ) : (
          <>
            {length('Glue gap', 'glueGap', true)}
            {length('Saw gap', 'sawGap')}
          </>
        )}
      </div>
      <div className="sec-head">
        <span className="lbl">{straight ? 'Insert stock' : 'Plug stock'}</span>
      </div>
      <div className="form">
        {length('Thickness', 'thickness')}
        <div className="form-row">
          <span className="form-label">Size</span>
          <span data-testid="plug-size">{plug ? `${formatLength(plug.w, u)} × ${formatLength(plug.l, u)}` : '—'}</span>
        </div>
      </div>
      {error ? <div className="form-error">{error}</div> : warning && <div className="form-error">{warning}</div>}
      <div className="cam-foot">
        {draft.id !== null && (
          <button className="btn" title={`Delete the inlay and its ${halfName(draft)}`} onClick={onDelete}>
            Delete
          </button>
        )}
        <span className="grow" />
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn pri" disabled={!ready} onClick={onOK}>
          OK
        </button>
      </div>
    </div>
  );
}
