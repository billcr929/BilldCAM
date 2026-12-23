// The 3D models in the left panel: each with its size and place on the stock.

import { useState } from 'react';
import type { Command } from '../core/commands';
import type { BilldDocument, Relief, ReliefUp } from '../core/model';
import { RELIEF_UPS, lying, notFlat, type ReliefPatch } from '../core/reliefCommands';
import { formatLength, parseLength, parseNumber, type Units } from '../core/units';
import { reliefBox } from '../cam/relief/place';
import { NumField, TextField } from './fields';
import { UP_NAMES } from './ImportStl';
import { Icon } from './icons';

export interface StockRect {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface Props {
  doc: BilldDocument;
  /** The stock's outline, when it is set up. */
  stock: StockRect | null;
  picked: string | null;
  onPick(id: string | null): void;
  onImport(): void;
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
}

/** Put a model in the middle of the stock; `fit` also sizes it to the stock's width or length, keeping its proportions. */
export function onStock(r: Relief, s: StockRect, fit: boolean): ReliefPatch {
  const [x, y] = [(s.minX + s.maxX) / 2, (s.minY + s.maxY) / 2];
  if (!fit) return { x, y };
  const b = reliefBox(r);
  const k = Math.min((s.maxX - s.minX) / (b.maxX - b.minX), (s.maxY - s.minY) / (b.maxY - b.minY));
  return { x, y, size: [r.size[0] * k, r.size[1] * k, r.size[2] * k] };
}

export function ReliefList({ doc, stock, picked, onPick, onImport, dispatch, onError }: Props) {
  const send = (cmd: Command) => {
    const err = dispatch(cmd);
    if (err) onError(err);
  };
  const list = doc.reliefs ?? [];
  return (
    <>
      <div className="sec-head sec-border">
        <span className="lbl">3D models</span>
        <button className="ib" onClick={onImport} aria-label="Import STL" title="Import STL">
          <Icon name="plus" width={2} />
        </button>
      </div>
      {list.length === 0 ? (
        <div className="empty">None</div>
      ) : (
        <ul className="layer-list" aria-label="3D models">
          {list.map((r) => (
            <li key={r.id} data-testid={`relief-${r.name}`}>
              <div className={'row layer-row step-row' + (r.id === picked ? ' active' : '')}>
                <button className="ib" onClick={() => send({ type: 'updateRelief', id: r.id, patch: { visible: !r.visible } })} aria-label={`${r.visible ? 'Hide' : 'Show'} ${r.name}`} aria-pressed={!r.visible}>
                  <Icon name={r.visible ? 'eye' : 'eyeOff'} color={r.visible ? '#3B4450' : '#A3AAB3'} />
                </button>
                <button className="layer-name" onClick={() => onPick(r.id === picked ? null : r.id)} aria-expanded={r.id === picked}>
                  <span className="step-name">{r.name}</span>
                  <span className="step-size">{r.size.map((v) => formatLength(v, doc.units)).join(' × ')}</span>
                </button>
                <button className="ib hover-only" onClick={() => send({ type: 'deleteRelief', id: r.id })} aria-label={`Delete ${r.name}`}>
                  <Icon name="trash" size={14} color="#8A929C" />
                </button>
              </div>
              {r.id === picked && <ReliefForm relief={r} units={doc.units} stock={stock} patch={(patch) => send({ type: 'updateRelief', id: r.id, patch })} />}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ReliefForm({ relief: r, units: u, stock, patch }: { relief: Relief; units: Units; stock: StockRect | null; patch(p: ReliefPatch): void }) {
  const [locked, setLocked] = useState(true);
  const unit = u === 'in' ? 'in' : 'mm';
  const resize = (i: 0 | 1 | 2, v: number) => {
    if (!(v > 0)) return;
    const k = v / r.size[i];
    const next = r.size.map((s, j) => (j === i ? v : locked ? s * k : s)) as [number, number, number];
    patch({ size: next });
  };
  const length = (label: string, mm: number, onValue: (mm: number) => void) => (
    <div className="form-row">
      <span className="form-label">{label}</span>
      <NumField label={label} value={formatLength(mm, u, false)} read={(t) => parseLength(t, u)} onValue={onValue} />
      <span className="muted">{unit}</span>
    </div>
  );
  const turnUp = (up: ReliefUp) => {
    // Another side up starts at the model's own proportions, at the scale it has now.
    const was = lying(r.natural, r.up).map(notFlat);
    const k = Math.cbrt((r.size[0] / was[0]!) * (r.size[1] / was[1]!) * (r.size[2] / was[2]!));
    patch({ up, size: lying(r.natural, up).map((v) => Math.max(0.01, v * k)) as [number, number, number] });
  };
  return (
    <div className="form relief-form" role="group" aria-label={`${r.name} settings`}>
      <div className="form-row one">
        <span className="form-label">Name</span>
        <TextField label="Model name" value={r.name} onValue={(name) => patch({ name })} />
      </div>
      {length('Model width', r.size[0], (v) => resize(0, v))}
      {length('Model length', r.size[1], (v) => resize(1, v))}
      {length('Model height', r.size[2], (v) => resize(2, v))}
      <label className="form-row check">
        <input type="checkbox" checked={locked} onChange={(e) => setLocked(e.target.checked)} />
        <span>Keep proportions</span>
      </label>
      <div className="form-row">
        <span className="form-label">Side up</span>
        <select className="fld" aria-label="Side up" value={r.up} onChange={(e) => turnUp(e.target.value as ReliefUp)}>
          {RELIEF_UPS.map((v) => (
            <option key={v} value={v}>
              {UP_NAMES[v]}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <span className="form-label">Rotation</span>
        <NumField label="Rotation" value={String(Math.round(r.angle * 1000) / 1000)} read={(t) => parseNumber(t.replace('°', ''))} onValue={(angle) => patch({ angle: angle % 360 })} />
        <span className="muted">°</span>
      </div>
      {length('Centre X', r.x, (x) => patch({ x }))}
      {length('Centre Y', r.y, (y) => patch({ y }))}
      {length('Top depth', r.depth, (depth) => patch({ depth }))}
      <div className="form-row">
        <button className="btn small" disabled={!stock} onClick={() => patch(onStock(r, stock!, false))}>
          Centre on stock
        </button>
        <button className="btn small" disabled={!stock} onClick={() => patch(onStock(r, stock!, true))}>
          Fit to stock
        </button>
      </div>
    </div>
  );
}
