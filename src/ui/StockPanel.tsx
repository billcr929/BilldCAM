// Stock setup, in the CAM side panel (VCarve-like, not a dialog). Changes show
// on the canvas straight away and go into the job on OK.

import { stockRect } from '../cam/stock';
import type { BilldDocument, Side, Stock, TwoSided, XYZero } from '../core/model';
import { formatLength, type Units } from '../core/units';
import { useMemo } from 'react';
import { LengthField, Seg } from './fields';
import { loadMaterials } from './library';

export type StockPick = 'rect' | 'shape' | 'zero';

interface Props {
  doc: BilldDocument;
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

/** Where X/Y zero is set when a face of a two-sided job is cut (see sideBoxes in cam/turn.ts). */
export function sideZeroName(stock: Stock, side: Side, units: Units): string {
  const two = stock.twoSided;
  const z = stock.xyZero;
  if (!two || side === two.first) return zeroName(z, units);
  if (two.pins) return 'Not moved';
  if (z.kind !== 'anchor') return 'Same spot on the board';
  const other = (f: 0 | 0.5 | 1) => (1 - f) as 0 | 0.5 | 1;
  return anchorName(two.turn === 'leftRight' ? { ...z, fx: other(z.fx) } : { ...z, fy: other(z.fy) });
}

/** Pins a new two-sided setup starts with, mm. The two distances differ, so the board only fits one way round. */
const DEFAULT_PINS = {
  in: { diameter: 6.35, near: 6.35, far: 12.7, into: 6.35 },
  mm: { diameter: 6, near: 6, far: 12, into: 6 },
};

export function StockPanel(props: Props) {
  const { doc, draft, box, modelHeight, picking, onPicking, onDraft } = props;
  const u = doc.units;
  const materials = useMemo(loadMaterials, []);
  const set = (patch: Partial<Stock>) => onDraft({ ...draft, ...patch });
  // The size from above doesn't need the thickness: with Model and nothing built yet it still shows.
  const r2 = stockRect(doc, draft);
  const rect = typeof r2 === 'string' ? null : r2;
  const thick = typeof box === 'string' ? null : box.top - box.bottom;
  // Picking a shape shows From shape straight away, before the click.
  const sizeMode = picking === 'shape' ? 'shape' : picking === 'rect' ? 'box' : draft.size.kind;
  const pickBtn = (p: StockPick, text: string) => (
    <button className={'btn small face-pick' + (picking === p ? ' on' : '')} aria-pressed={picking === p} onClick={() => onPicking(picking === p ? null : p)}>
      {text}
    </button>
  );
  const setBox = (k: 'w' | 'l' | 'x' | 'y', v: number) => {
    if (!rect) return;
    const b = { minX: rect.minX, minY: rect.minY, maxX: rect.maxX, maxY: rect.maxY };
    if (k === 'w') b.maxX = b.minX + v;
    if (k === 'l') b.maxY = b.minY + v;
    if (k === 'x') [b.minX, b.maxX] = [v, v + (rect.maxX - rect.minX)];
    if (k === 'y') [b.minY, b.maxY] = [v, v + (rect.maxY - rect.minY)];
    set({ size: { kind: 'box', ...b } });
  };
  return (
    <div className="stock-panel" role="group" aria-label="Stock setup">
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
                if (rect) set({ size: { kind: 'box', minX: rect.minX, minY: rect.minY, maxX: rect.maxX, maxY: rect.maxY } });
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
            <LengthField label="Margin" mm={draft.size.margin} units={u} onValue={(v) => draft.size.kind === 'shape' && v >= 0 && set({ size: { ...draft.size, margin: v } })} />
          </div>
        )}
        <div className="form-row">
          <span className="form-label">Width</span>
          <LengthField label="Width" mm={rect ? rect.maxX - rect.minX : 0} units={u} disabled={!rect || sizeMode !== 'box'} onValue={(v) => v > 0 && setBox('w', v)} />
          <span className="form-label">Length</span>
          <LengthField label="Length" mm={rect ? rect.maxY - rect.minY : 0} units={u} disabled={!rect || sizeMode !== 'box'} onValue={(v) => v > 0 && setBox('l', v)} />
        </div>
        {sizeMode === 'box' && (
          <div className="form-row">
            <span className="form-label">Left X</span>
            <LengthField label="Left X" mm={rect?.minX ?? 0} units={u} disabled={!rect} onValue={(v) => setBox('x', v)} />
            <span className="form-label">Front Y</span>
            <LengthField label="Front Y" mm={rect?.minY ?? 0} units={u} disabled={!rect} onValue={(v) => setBox('y', v)} />
          </div>
        )}
      </div>

      <div className="sec-head">
        <span className="lbl">Thickness</span>
      </div>
      <div className="form">
        <div className="form-row">
          <Seg
            label="Thickness"
            value={draft.thickness.kind}
            options={[
              ['model', 'Model'],
              ['custom', 'Custom'],
            ]}
            onChange={(k) => set({ thickness: k === 'model' ? { kind: 'model' } : { kind: 'custom', t: thick ?? modelHeight ?? 19.05 } })}
          />
          {draft.thickness.kind === 'custom' ? (
            <LengthField label="Thickness" mm={draft.thickness.t} units={u} onValue={(v) => v > 0 && set({ thickness: { kind: 'custom', t: v } })} />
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
        <span className="lbl">Sides</span>
      </div>
      <SidesForm draft={draft} units={u} set={set} />

      <div className="sec-head">
        <span className="lbl">Material</span>
      </div>
      <div className="form">
        <div className="form-row">
          <select
            className="fld grow"
            aria-label="Material"
            value={draft.material.id}
            onChange={(e) => {
              const m = materials.find((x) => x.id === e.target.value);
              if (m) set({ material: m });
            }}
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
          <LengthField label="Safe Z" mm={draft.safeZ} units={u} onValue={(v) => v > 0 && set({ safeZ: v })} />
        </div>
      </div>
      {typeof box === 'string' && <div className="form-error">{box}</div>}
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

function SidesForm({ draft, units, set }: { draft: Stock; units: Units; set(patch: Partial<Stock>): void }) {
  const two = draft.twoSided;
  const pins = two?.pins;
  const change = (patch: Partial<TwoSided>) => two && set({ twoSided: { ...two, ...patch } });
  const pin = (label: string, k: keyof typeof DEFAULT_PINS.in, zero = false) =>
    pins && (
      <div className="form-row sub">
        <span className="form-label">{label}</span>
        <LengthField label={label} mm={pins[k]} units={units} onValue={(v) => (v > 0 || (zero && v === 0)) && change({ pins: { ...pins, [k]: v } })} />
      </div>
    );
  const leftRight = two?.turn === 'leftRight';
  return (
    <div className="form">
      <div className="form-row">
        <Seg
          label="Sides"
          value={two ? 'two' : 'one'}
          options={[
            ['one', 'One'],
            ['two', 'Two'],
          ]}
          onChange={(v) => set({ twoSided: v === 'two' ? (two ?? { turn: 'leftRight', first: 'top' }) : undefined })}
        />
      </div>
      {two && (
        <>
          <div className="form-row">
            <span className="form-label">Turn</span>
            <Seg
              label="Turn"
              value={two.turn}
              options={[
                ['leftRight', 'Left to right'],
                ['frontBack', 'Front to back'],
              ]}
              onChange={(v) => change({ turn: v })}
            />
          </div>
          <div className="form-row">
            <span className="form-label">First</span>
            <Seg
              label="First side"
              value={two.first}
              options={[
                ['top', 'Top'],
                ['bottom', 'Bottom'],
              ]}
              onChange={(v) => change({ first: v })}
            />
          </div>
          <div className="form-row">
            <span className="form-label">Align by</span>
            <Seg
              label="Align by"
              value={pins ? 'pins' : 'zero'}
              options={[
                ['zero', 'X/Y zero'],
                ['pins', 'Pins'],
              ]}
              onChange={(v) => change({ pins: v === 'pins' ? (pins ?? DEFAULT_PINS[units]) : undefined })}
            />
          </div>
          {pin('Pin diameter', 'diameter')}
          {pin(leftRight ? 'From front' : 'From left', 'near')}
          {pin(leftRight ? 'From back' : 'From right', 'far')}
          {pin('Into table', 'into', true)}
          <div className="form-row">
            <span className="form-label">Second zero</span>
            <span data-testid="second-zero">{sideZeroName(draft, two.first === 'top' ? 'bottom' : 'top', units)}</span>
          </div>
        </>
      )}
    </div>
  );
}
