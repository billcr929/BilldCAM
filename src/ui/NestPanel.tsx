// Nest settings, in the CAM side panel like stock setup. The layout shows on
// the canvas while it is searched for and goes into the job on OK.

import { useMemo } from 'react';
import type { BilldDocument, Sheets } from '../core/model';
import { formatLength, parseLength, parseNumber } from '../core/units';
import { MAX_COPIES } from '../nest/engine';
import type { Part } from '../nest/parts';
import { LengthField, NumField } from './fields';
import type { NestState } from './useNest';

export type Turns = 'none' | '180' | '90' | '45' | '15';

export const TURN_ANGLES: Record<Turns, readonly number[]> = {
  none: [0],
  '180': [0, 180],
  '90': [0, 90, 180, 270],
  '45': Array.from({ length: 8 }, (_, i) => i * 45),
  '15': Array.from({ length: 24 }, (_, i) => i * 15),
};

export interface NestDraft {
  /** Null until a size is known; there is no default sheet. */
  readonly width: number | null;
  readonly length: number | null;
  /** The first sheet's front left corner. */
  readonly x: number;
  readonly y: number;
  readonly gap: number;
  readonly edge: number;
  readonly turns: Turns;
  /** How many of each part, by part key; 1 where not set. */
  readonly qty: Readonly<Record<string, number>>;
}

export function draftBox(d: NestDraft): Sheets['box'] | null {
  return d.width === null || d.length === null ? null : { minX: d.x, minY: d.y, maxX: d.x + d.width, maxY: d.y + d.length };
}

/** Parts by the step that makes them; numbered when one step makes several. */
export function partNames(parts: readonly Part[]): string[] {
  const base = parts.map((p) => p.step ?? 'Shape');
  return base.map((b, i) => (base.filter((x) => x === b).length > 1 ? `${b} (${base.slice(0, i + 1).filter((x) => x === b).length})` : b));
}

function Thumb({ part }: { part: Part }) {
  const d = useMemo(() => {
    const pts = part.outline.flat();
    const minX = Math.min(...pts.map((p) => p[0]));
    const maxY = Math.max(...pts.map((p) => p[1]));
    const k = 26 / Math.max(part.width, part.height);
    const [ox, oy] = [(28 - part.width * k) / 2, (28 - part.height * k) / 2];
    return part.outline.map((poly) => 'M' + poly.map(([x, y]) => `${(ox + (x - minX) * k).toFixed(1)} ${(oy + (maxY - y) * k).toFixed(1)}`).join('L') + 'Z').join('');
  }, [part]);
  return (
    <svg className="nest-thumb" width={28} height={28} viewBox="0 0 28 28" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

interface Props {
  doc: BilldDocument;
  parts: readonly Part[];
  draft: NestDraft;
  state: NestState;
  onDraft(d: NestDraft): void;
  onOK(): void;
  onCancel(): void;
}

export function NestPanel({ doc, parts, draft, state, onDraft, onOK, onCancel }: Props) {
  const u = doc.units;
  const set = (patch: Partial<NestDraft>) => onDraft({ ...draft, ...patch });
  const names = partNames(parts);
  const m = doc.stock?.material;
  const bit = m?.tools.find((t) => t.id === m.profileTool);
  const r = state.result;
  const size = (label: string, mm: number | null, onValue: (v: number) => void) => (
    <NumField label={label} value={mm === null ? '' : formatLength(mm, u, false)} read={(t) => parseLength(t, u)} onValue={(v) => v > 0 && onValue(v)} />
  );
  const count = r?.placed.length ?? 0;
  return (
    <div className="stock-panel" role="group" aria-label="Nest">
      <div className="sec-head">
        <span className="lbl">Sheet</span>
      </div>
      <div className="form">
        <div className="form-row">
          <span className="form-label">Width</span>
          {size('Sheet width', draft.width, (v) => set({ width: v }))}
          <span className="form-label">Length</span>
          {size('Sheet length', draft.length, (v) => set({ length: v }))}
        </div>
        <div className="form-row">
          <span className="form-label">Edge</span>
          <LengthField label="Edge margin" mm={draft.edge} units={u} onValue={(v) => v >= 0 && set({ edge: v })} />
          <span className="form-label">Gap</span>
          <LengthField label="Gap" mm={draft.gap} units={u} onValue={(v) => v >= 0 && set({ gap: v })} />
        </div>
        {bit && draft.gap < bit.diameter - 1e-6 && <div className="tp-error">Gap is less than {bit.name}</div>}
        <div className="form-row">
          <span className="form-label">Rotate</span>
          <select className="fld" aria-label="Rotate" value={draft.turns} onChange={(e) => set({ turns: e.target.value as Turns })}>
            <option value="none">None</option>
            <option value="180">180° only</option>
            <option value="90">90° steps</option>
            <option value="45">45° steps</option>
            <option value="15">15° steps</option>
          </select>
        </div>
      </div>
      <div className="sec-head">
        <span className="lbl">Parts</span>
        <span className="muted">Quantity</span>
      </div>
      {parts.length === 0 && <div className="empty">No closed shapes</div>}
      <ul className="nest-list">
        {parts.map((p, i) => (
          <li key={p.key} className="nest-row" data-testid={`nest-part-${i}`}>
            <Thumb part={p} />
            <div className="tp-text">
              <div className="tp-name">{names[i]}</div>
              <div className="tp-sub">
                {formatLength(p.width, u)} × {formatLength(p.height, u)}
              </div>
            </div>
            <NumField
              label={`Quantity of ${names[i]}`}
              value={String(draft.qty[p.key] ?? 1)}
              read={(t) => {
                const n = parseNumber(t);
                return n !== null && Number.isInteger(n) && n >= 0 && n <= MAX_COPIES ? n : null;
              }}
              onValue={(n) => set({ qty: { ...draft.qty, [p.key]: n } })}
            />
          </li>
        ))}
      </ul>
      {state.error && <div className="form-error">{state.error}</div>}
      {r?.unplaced.map((x) => (
        <div key={x.part} className="form-error">
          {names[x.part]} doesn’t fit the sheet
        </div>
      ))}
      {(r || state.searching) && (
        <div className="nest-sum" role="status" aria-label="Layout">
          {r && (
            <span className="strong">
              {count} {count === 1 ? 'part' : 'parts'} · {r.sheets} {r.sheets === 1 ? 'sheet' : 'sheets'} · {Math.round(r.used * 100)}% used
            </span>
          )}
          {state.searching && <span className="muted">Searching…</span>}
        </div>
      )}
      <div className="cam-foot">
        <span className="grow" />
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn pri" disabled={!r || r.unplaced.length > 0} onClick={onOK}>
          OK
        </button>
      </div>
    </div>
  );
}
