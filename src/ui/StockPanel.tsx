// The numbers of the stock setup screen, beside the canvas. Changes show there
// straight away and go into the job on OK.

import { useContext, type ReactNode } from 'react';
import { stockRect, stockUnfinished } from '../cam/stock';
import type { BilldDocument, Side, Stock, TwoSided, XYZero } from '../core/model';
import { formatLength, type Units } from '../core/units';
import { AnchorGrid, spotName } from './AnchorGrid';
import { LengthField, Seg, TextField, above, notBelow, type Accept } from './fields';
import { FARTHEST_END, HIGHEST_END } from '../core/camCommands';
import { SideFields } from './SideFields';
import { partOfEdge } from '../core/sides';
import { switchMaterial, type BitLibrary } from '../cam/bitLibrary';
import { loadEndAt } from './library';
import { SectionsContext } from './sections';
import { TilingForm } from './TilingForm';

export type StockPick = 'rect' | 'shape' | 'side' | 'zero';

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
  /** A side of a part can be set up: this is one, or it is new stock and something is built. */
  sides: boolean;
  /** True when the job already has stock (so Remove makes sense). */
  existing: boolean;
  onRemove(): void;
}

export function zeroName(z: XYZero, units: Units): string {
  if (z.kind === 'anchor') return spotName(z);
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

/** Where X/Y zero is set when a face of a two-sided job is cut (see sideBoxes in cam/turn.ts). */
export function sideZeroName(stock: Stock, side: Side, units: Units): string {
  const two = stock.twoSided;
  const z = stock.xyZero;
  if (!two || side === two.first) return zeroName(z, units);
  if (two.pins) return 'Not moved';
  if (z.kind !== 'anchor') return 'Same spot on the board';
  const other = (f: 0 | 0.5 | 1) => (1 - f) as 0 | 0.5 | 1;
  return spotName(two.turn === 'leftRight' ? { ...z, fx: other(z.fx) } : { ...z, fy: other(z.fy) });
}

/** Pins a new two-sided setup starts with, mm. The two distances differ, so the board only fits one way round. */
const DEFAULT_PINS = {
  in: { diameter: 6.35, near: 6.35, far: 12.7, into: 6.35 },
  mm: { diameter: 6, near: 6, far: 12, into: 6 },
};

export function StockPanel(props: Props) {
  const { doc, draft, box, modelHeight, picking, onPicking, onDraft } = props;
  const sections = useContext(SectionsContext);
  const u = doc.units;
  const materials = props.library.materials;
  /** Changes the draft, and what the named box follows: an equation, or nothing for a plain number. */
  const set = (patch: Partial<Stock>, box?: string, expr?: string) => onDraft(withExpr({ ...draft, ...patch }, box, expr));
  const linked = (box: string) => ({ linked: true, expr: draft.exprs?.[box] });
  const linkedSize = (box: string) => (draft.size.kind === 'box' ? linked(box) : {});
  // The size from above doesn't need the thickness: with Model and nothing built yet it still shows.
  const side = draft.size.kind === 'side';
  // A side's size follows the part, so it is known only once the draft is worked out.
  const r2 = side ? box : stockRect(doc, draft);
  // A rectangle's own numbers, some maybe not entered yet; else the box around the shape.
  const rect = draft.size.kind === 'box' ? draft.size : typeof r2 === 'string' ? null : r2;
  const thick = typeof box === 'string' ? null : box.top - box.bottom;
  // Picking a shape shows From shape straight away, before the click.
  const plug = draft.size.kind === 'inlay';
  const sizeMode = side || picking === 'side' ? 'side' : picking === 'shape' ? 'shape' : picking === 'rect' ? 'box' : draft.size.kind;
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
  const custom = draft.thickness.kind === 'custom' ? draft.thickness.t : null;
  return (
    <aside className="panel panel-right stock-panel" role="group" aria-label="Stock setup">
      <div className="stock-body">
        {props.boardName !== null && (
          <Under label="Name">
            <TextField label="Stock name" value={props.boardName} onValue={props.onBoardName} />
          </Under>
        )}

        <h2 className="lbl">Size from</h2>
        {!plug && (
          <div className="form-row">
            <Seg
              label="Stock size from"
              value={sizeMode === 'shape' || sizeMode === 'side' ? sizeMode : 'box'}
              options={[
                // A side set up already stays one.
                ...(side && props.existing ? [] : ([['box', 'Size'], ['shape', 'Shape']] as const)),
                ...(props.sides ? ([['side', 'Part side']] as const) : []),
              ]}
              onChange={(m) => {
                if (m === 'box') {
                  onPicking(null);
                  if (rect && draft.size.kind !== 'box') onDraft(withSize(draft, { kind: 'box', minX: rect.minX, minY: rect.minY, maxX: rect.maxX, maxY: rect.maxY }));
                }
                if (m === 'shape') onPicking('shape');
                if (m === 'side') onPicking('side');
              }}
            />
            {sizeMode === 'box' ? pickBtn('rect', 'Draw') : sizeMode === 'side' ? pickBtn('side', 'Pick side') : pickBtn('shape', 'Pick shape')}
          </div>
        )}
        {draft.size.kind === 'shape' && (
          <div className="form-row">
            <span className="form-label">Shape</span>
            <span className="grow">{props.shapeName ?? '—'}</span>
          </div>
        )}
        {draft.size.kind === 'side' && <SideFields size={draft.size} part={partOfEdge(doc, draft.size.edge)} onSize={(size) => set({ size })} />}
        <div className="stock-grid">
          <Under label="Width (X)">
            <LengthField label="Width (X)" mm={rect ? rect.maxX - rect.minX : 0} units={u} disabled={!rect || sizeMode !== 'box'} {...linkedSize('width')} accept={above} onValue={(v, e) => setBox('width', v, e)} />
          </Under>
          <Under label="Depth (Y)">
            <LengthField label="Depth (Y)" mm={rect ? rect.maxY - rect.minY : 0} units={u} disabled={!rect || sizeMode !== 'box'} {...linkedSize('length')} accept={above} onValue={(v, e) => setBox('length', v, e)} />
          </Under>
          {sizeMode === 'box' && (
            <>
              <Under label="Left X">
                <LengthField label="Left X" mm={rect?.minX ?? 0} units={u} disabled={!rect} {...linkedSize('x')} onValue={(v, e) => setBox('x', v, e)} />
              </Under>
              <Under label="Front Y">
                <LengthField label="Front Y" mm={rect?.minY ?? 0} units={u} disabled={!rect} {...linkedSize('y')} onValue={(v, e) => setBox('y', v, e)} />
              </Under>
            </>
          )}
          {draft.size.kind !== 'box' && (
            <Under label="Margin">
              <LengthField label="Margin" mm={draft.size.margin} units={u} {...linked('margin')} accept={notBelow} onValue={(v, e) => draft.size.kind !== 'box' && set({ size: { ...draft.size, margin: v } }, 'margin', e)} />
            </Under>
          )}
        </div>

        <h2 className="lbl">Thickness</h2>
        <div className="form-row">
          {/* With nothing built there is no model to take the thickness from. */}
          {(modelHeight !== null || custom === null) && (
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
          {custom !== null ? (
            <LengthField label="Thickness" mm={custom} units={u} {...linked('thickness')} accept={above} onValue={(v, e) => set({ thickness: { kind: 'custom', t: v } }, 'thickness', e)} />
          ) : (
            <span className="muted">{modelHeight === null ? '—' : formatLength(modelHeight, u)}</span>
          )}
        </div>
        {custom !== null && modelHeight !== null && custom > modelHeight + 1e-6 && (
          <div className="form-row">
            <span className="grow">Model at</span>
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

        <h2 className="lbl">Zero</h2>
        <div className="form-row">
          <AnchorGrid
            label="X/Y zero"
            fx={draft.xyZero.kind === 'anchor' ? draft.xyZero.fx : undefined}
            fy={draft.xyZero.kind === 'anchor' ? draft.xyZero.fy : undefined}
            onPick={(fx, fy) => set({ xyZero: { kind: 'anchor', fx, fy } })}
          />
          <div className="form-col">
            <span className="form-label">X/Y zero</span>
            <span>{zeroName(draft.xyZero, u)}</span>
            {!plug && pickBtn('zero', 'Pick point')}
          </div>
        </div>
        <div className="form-row">
          <span className="grow">Z zero</span>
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

        <h2 className="lbl">Material</h2>
        <div className="stock-grid">
          <Under label="Material" wide>
            <select
              className="fld"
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
          </Under>
          <Under label="Safe Z">
            <LengthField label="Safe Z" mm={draft.safeZ} units={u} {...linked('safeZ')} accept={above} onValue={(v, e) => set({ safeZ: v }, 'safeZ', e)} />
          </Under>
        </div>

        {!side && (sections.has('twoSided') || draft.twoSided) && (
          <>
            <h2 className="lbl">Sides</h2>
            <SidesForm draft={draft} units={u} set={set} />
          </>
        )}
        {(sections.has('tiling') || draft.tiling) && (
          <>
            <h2 className="lbl">Tiling</h2>
            <TilingForm draft={draft} units={u} onDraft={onDraft} />
          </>
        )}
        {(sections.has('endAt') || draft.endAt) && (
          <>
            <h2 className="lbl">End position</h2>
            <EndForm draft={draft} units={u} onDraft={onDraft} />
          </>
        )}
        {typeof box === 'string' && !stockUnfinished(draft) && <div className="form-error">{box}</div>}
      </div>
      <div className="cam-foot">
        {props.existing && (
          <button className="btn" onClick={props.onRemove}>
            {plug ? 'Delete inlay' : 'Remove'}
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
    </aside>
  );
}

/** A box under its name. */
function Under({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={'under' + (wide ? ' wide' : '')}>
      <span className="form-label">{label}</span>
      {children}
    </div>
  );
}

const endSpotOk: Accept = (v) => (Math.abs(v) <= FARTHEST_END ? v : 'Must be within 400"');
const endHeightOk: Accept = (v) => (v > 0 && v <= HIGHEST_END ? v : 'Must be more than zero, up to 40"');

/** Where the bit goes when a program is done: nowhere, or to a spot measured from X/Y zero. */
function EndForm({ draft, units, onDraft }: { draft: Stock; units: Units; onDraft(s: Stock): void }) {
  const end = draft.endAt;
  const turn = (on: boolean) => {
    if (on === !!end) return;
    const { endAt: _at, ...rest } = draft;
    const { endX: _x, endY: _y, endZ: _z, ...exprs } = draft.exprs ?? {};
    onDraft({ ...rest, exprs, ...(on ? { endAt: loadEndAt() ?? { x: 0, y: 0, z: draft.safeZ } } : {}) });
  };
  const field = (name: string, label: string, k: 'x' | 'y' | 'z', box: string) =>
    end && (
      <Under label={name}>
        <LengthField label={label} mm={end[k]} units={units} linked expr={draft.exprs?.[box]} accept={k === 'z' ? endHeightOk : endSpotOk} onValue={(v, e) => onDraft(withExpr({ ...draft, endAt: { ...end, [k]: v } }, box, e))} />
      </Under>
    );
  return (
    <>
      <div className="form-row">
        <Seg
          label="End position"
          value={end ? 'go' : 'stay'}
          options={[
            ['stay', 'Above last cut'],
            ['go', 'Go to'],
          ]}
          onChange={(v) => turn(v === 'go')}
        />
      </div>
      {end && (
        <div className="stock-grid">
          {field('X', 'End X', 'x', 'endX')}
          {field('Y', 'End Y', 'y', 'endY')}
          {field('Height', 'End height', 'z', 'endZ')}
        </div>
      )}
    </>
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
        <LengthField label={label} mm={pins[k]} units={units} accept={zero ? notBelow : above} onValue={(v) => change({ pins: { ...pins, [k]: v } })} />
      </div>
    );
  const leftRight = two?.turn === 'leftRight';
  return (
    <div className="stock-sides">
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
