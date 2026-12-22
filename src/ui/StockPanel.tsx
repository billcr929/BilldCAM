// Stock setup, in the CAM side panel (VCarve-like, not a dialog). Changes show
// on the canvas straight away and go into the job on OK.

import { stockRect, stockUnfinished } from '../cam/stock';
import type { BilldDocument, Stock, XYZero } from '../core/model';
import { formatLength, type Units } from '../core/units';
import { LengthField, Seg, TextField, above, notBelow } from './fields';
import { switchMaterial, type BitLibrary } from '../cam/bitLibrary';

export type StockPick = 'rect' | 'shape' | 'zero';

interface Props {
  doc: BilldDocument;
  library: BitLibrary;
  draft: Stock;
  /** The stock box the draft works out to, or why it can't be. */
  box: { minX: number; minY: number; maxX: number; maxY: number; bottom: number; top: number } | string;
  /** Height of the model, or null when nothing is built. */
  modelHeight: number | null;
  /** Name of the shape a `shape` size follows. */
  shapeName: string | null;
  picking: StockPick | null;
  onPicking(p: StockPick | null): void;
  onDraft(s: Stock): void;
  onOK(): void;
  onCancel(): void;
  /** The board's name in a job with several; null in a job with just the one stock. */
  boardName: string | null;
  onBoardName(name: string): void;
  /** True when the job already has stock (so Remove makes sense). */
  existing: boolean;
  onRemove(): void;
}

const ANCHORS: XYZero[] = [1, 0.5, 0].flatMap((fy) => [0, 0.5, 1].map((fx) => ({ kind: 'anchor', fx, fy }) as XYZero));
const anchorName = (a: Extract<XYZero, { kind: 'anchor' }>) => {
  const v = a.fy === 1 ? 'Back' : a.fy === 0 ? 'Front' : '';
  const h = a.fx === 0 ? 'left' : a.fx === 1 ? 'right' : '';
  if (!v && !h) return 'Centre';
  if (!v) return h === 'left' ? 'Left middle' : 'Right middle';
  if (!h) return `${v} middle`;
  return `${v} ${h}`;
};

export function zeroName(z: XYZero, units: Units): string {
  if (z.kind === 'anchor') return anchorName(z);
  if (z.kind === 'point') return 'Sketch point';
  return `${formatLength(z.x, units)}, ${formatLength(z.y, units)}`;
}

/** The stock with one box's equation set, or taken away. */
function withExpr(stock: Stock, box?: string, expr?: string): Stock {
  if (!box) return stock;
  const { [box]: _old, ...others } = stock.exprs ?? {};
  return { ...stock, exprs: expr ? { ...others, [box]: expr } : others };
}

/** A new size for the stock, drawn or picked, so the old size's equations no longer count. */
export function withSize(stock: Stock, size: Stock['size']): Stock {
  const { width: _w, length: _l, x: _x, y: _y, ...others } = stock.exprs ?? {};
  return { ...stock, size, exprs: others };
}

export function StockPanel(props: Props) {
  const { doc, draft, box, modelHeight, picking, onPicking, onDraft } = props;
  const u = doc.units;
  const materials = props.library.materials;
  /** Changes the draft, and what the named box follows: an equation, or nothing for a plain number. */
  const set = (patch: Partial<Stock>, box?: string, expr?: string) => onDraft(withExpr({ ...draft, ...patch }, box, expr));
  const linked = (box: string) => ({ linked: true, expr: draft.exprs?.[box] });
  const linkedSize = (box: string) => (draft.size.kind === 'box' ? linked(box) : {});
  // The size from above doesn't need the thickness: with Model and nothing built yet it still shows.
  const r2 = stockRect(doc, draft);
  // A rectangle's own numbers, some maybe not entered yet; else the box around the shape.
  const rect = draft.size.kind === 'box' ? draft.size : typeof r2 === 'string' ? null : r2;
  const thick = typeof box === 'string' ? null : box.top - box.bottom;
  // Picking a shape shows From shape straight away, before the click.
  const sizeMode = picking === 'shape' ? 'shape' : picking === 'rect' ? 'box' : draft.size.kind;
  const pickBtn = (p: StockPick, text: string) => (
    <button className={'btn small face-pick' + (picking === p ? ' on' : '')} aria-pressed={picking === p} onClick={() => onPicking(picking === p ? null : p)}>
      {text}
    </button>
  );
  const setBox = (k: 'width' | 'length' | 'x' | 'y', v: number, expr?: string) => {
    if (!rect) return;
    const b = { minX: rect.minX, minY: rect.minY, maxX: rect.maxX, maxY: rect.maxY };
    if (k === 'width') b.maxX = b.minX + v;
    if (k === 'length') b.maxY = b.minY + v;
    if (k === 'x') [b.minX, b.maxX] = [v, v + (rect.maxX - rect.minX)];
    if (k === 'y') [b.minY, b.maxY] = [v, v + (rect.maxY - rect.minY)];
    set({ size: { kind: 'box', ...b } }, k, expr);
  };
  return (
    <div className="stock-panel" role="group" aria-label="Stock setup">
      {props.boardName !== null && (
        <div className="form board-name">
          <div className="form-row">
            <span className="form-label">Name</span>
            <TextField label="Stock name" value={props.boardName} onValue={props.onBoardName} />
          </div>
        </div>
      )}
      <div className="sec-head">
        <span className="lbl">Stock size</span>
      </div>
      <div className="form">
        <div className="form-row">
          <Seg
            label="Stock size from"
            value={sizeMode}
            options={[
              ['box', 'Rectangle'],
              ['shape', 'From shape'],
            ]}
            onChange={(m) => {
              if (m === 'box') {
                onPicking(null);
                if (rect && draft.size.kind !== 'box') onDraft(withSize(draft, { kind: 'box', minX: rect.minX, minY: rect.minY, maxX: rect.maxX, maxY: rect.maxY }));
              }
              if (m === 'shape') onPicking('shape');
            }}
          />
          {sizeMode === 'box' ? pickBtn('rect', 'Draw') : pickBtn('shape', 'Pick shape')}
        </div>
        {draft.size.kind === 'shape' && (
          <div className="form-row">
            <span className="form-label">Shape</span>
            <span className="grow">{props.shapeName ?? '—'}</span>
          </div>
        )}
        {draft.size.kind === 'shape' && (
          <div className="form-row">
            <span className="form-label">Margin</span>
            <LengthField label="Margin" mm={draft.size.margin} units={u} {...linked('margin')} accept={notBelow} onValue={(v, e) => draft.size.kind === 'shape' && set({ size: { ...draft.size, margin: v } }, 'margin', e)} />
          </div>
        )}
        <div className="form-row">
          <span className="form-label">Width</span>
          <LengthField label="Width" mm={rect ? rect.maxX - rect.minX : 0} units={u} disabled={!rect || sizeMode !== 'box'} {...linkedSize('width')} accept={above} onValue={(v, e) => setBox('width', v, e)} />
          <span className="form-label">Length</span>
          <LengthField label="Length" mm={rect ? rect.maxY - rect.minY : 0} units={u} disabled={!rect || sizeMode !== 'box'} {...linkedSize('length')} accept={above} onValue={(v, e) => setBox('length', v, e)} />
        </div>
        {sizeMode === 'box' && (
          <div className="form-row">
            <span className="form-label">Left X</span>
            <LengthField label="Left X" mm={rect?.minX ?? 0} units={u} disabled={!rect} {...linkedSize('x')} onValue={(v, e) => setBox('x', v, e)} />
            <span className="form-label">Front Y</span>
            <LengthField label="Front Y" mm={rect?.minY ?? 0} units={u} disabled={!rect} {...linkedSize('y')} onValue={(v, e) => setBox('y', v, e)} />
          </div>
        )}
      </div>

      <div className="sec-head">
        <span className="lbl">Thickness</span>
      </div>
      <div className="form">
        <div className="form-row">
          {/* With nothing built there is no model to take the thickness from. */}
          {(modelHeight !== null || draft.thickness.kind === 'model') && (
            <Seg
              label="Thickness"
              value={draft.thickness.kind}
              options={[
                ['model', 'Model'],
                ['custom', 'Custom'],
              ]}
              onChange={(k) => set({ thickness: k === 'model' ? { kind: 'model' } : { kind: 'custom', t: thick ?? modelHeight ?? NaN } }, 'thickness')}
            />
          )}
          {draft.thickness.kind === 'custom' ? (
            <LengthField label="Thickness" mm={draft.thickness.t} units={u} {...linked('thickness')} accept={above} onValue={(v, e) => set({ thickness: { kind: 'custom', t: v } }, 'thickness', e)} />
          ) : (
            <span className="muted">{modelHeight === null ? '—' : formatLength(modelHeight, u)}</span>
          )}
        </div>
        {draft.thickness.kind === 'custom' && modelHeight !== null && draft.thickness.t > modelHeight + 1e-6 && (
          <div className="form-row">
            <span className="form-label">Model at</span>
            <Seg
              label="Model position"
              value={draft.modelAt}
              options={[
                ['top', 'Top'],
                ['bottom', 'Bottom'],
              ]}
              onChange={(v) => set({ modelAt: v })}
            />
          </div>
        )}
      </div>

      <div className="sec-head">
        <span className="lbl">Z zero</span>
      </div>
      <div className="form">
        <div className="form-row">
          <Seg
            label="Z zero"
            value={draft.zZero}
            options={[
              ['top', 'Top'],
              ['bottom', 'Bottom'],
            ]}
            onChange={(v) => set({ zZero: v })}
          />
        </div>
      </div>

      <div className="sec-head">
        <span className="lbl">X/Y zero</span>
      </div>
      <div className="form">
        <div className="form-row">
          <div className="anchor-grid" role="group" aria-label="X/Y zero">
            {ANCHORS.map((a) => {
              const an = a as Extract<XYZero, { kind: 'anchor' }>;
              const on = draft.xyZero.kind === 'anchor' && draft.xyZero.fx === an.fx && draft.xyZero.fy === an.fy;
              return <button key={`${an.fx},${an.fy}`} className={'anchor' + (on ? ' on' : '')} aria-pressed={on} aria-label={anchorName(an)} title={anchorName(an)} onClick={() => set({ xyZero: a })} />;
            })}
          </div>
          <div className="form-col">
            <span>{zeroName(draft.xyZero, u)}</span>
            {pickBtn('zero', 'Pick point')}
          </div>
        </div>
      </div>

      <div className="sec-head">
        <span className="lbl">Material</span>
      </div>
      <div className="form">
        <div className="form-row">
          <select
            className="fld grow"
            aria-label="Material"
            value={draft.material.id}
            onChange={(e) => set({ material: switchMaterial(props.library, draft.material, e.target.value, new Set(doc.toolpaths.map((t) => t.toolId))) })}
          >
            {!materials.some((m) => m.id === draft.material.id) && <option value={draft.material.id}>{draft.material.name}</option>}
            {materials.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="form">
        <div className="form-row">
          <span className="form-label">Safe Z</span>
          <LengthField label="Safe Z" mm={draft.safeZ} units={u} {...linked('safeZ')} accept={above} onValue={(v, e) => set({ safeZ: v }, 'safeZ', e)} />
        </div>
      </div>
      {typeof box === 'string' && !stockUnfinished(draft) && <div className="form-error">{box}</div>}
      <div className="cam-foot">
        {props.existing && (
          <button className="btn" onClick={props.onRemove}>
            Remove
          </button>
        )}
        <span className="grow" />
        <button className="btn" onClick={props.onCancel}>
          Cancel
        </button>
        <button className="btn pri" disabled={typeof box === 'string'} onClick={props.onOK}>
          OK
        </button>
      </div>
    </div>
  );
}
