// What came from Fusion, before any of it goes into the job: which parts, and
// how big the stock is for each thickness.

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Command } from '../core/commands';
import type { BilldDocument, Stock } from '../core/model';
import { MM_PER_INCH, formatLength } from '../core/units';
import { groupName, importCommand, layOut, type FusionImport, type ImportGroup, type Sheet } from '../fusion/place';
import { LengthField, OptField, above, notBelow } from './fields';

interface Props {
  doc: BilldDocument;
  from: FusionImport;
  /** Zero, safe height, material and bits for new stock. */
  stock: Stock;
  onAdd(cmd: Command): void;
  onCancel(): void;
}

export function FusionDialog({ doc, from, stock, onAdd, onCancel }: Props) {
  const u = doc.units;
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [sizes, setSizes] = useState<Readonly<Record<string, Partial<Sheet>>>>({});
  const bit = stock.material.tools.find((t) => t.id === stock.material.profileTool)?.diameter ?? 0.25 * MM_PER_INCH;
  const [gap, setGap] = useState(bit + 0.125 * MM_PER_INCH);
  const [edge, setEdge] = useState(0.5 * MM_PER_INCH);
  const [error, setError] = useState<string | null>(null);

  // Typing goes here, not into a box of the panel behind.
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => box.current?.focus(), []);

  const toggle = (keys: readonly string[], on: boolean) => {
    setError(null);
    setOff((was) => {
      const next = new Set(was);
      for (const k of keys) if (on) next.delete(k);
      else next.add(k);
      return next;
    });
  };
  const sheetOf = (g: ImportGroup): Sheet | null => {
    const { width, length } = sizes[g.key] ?? {};
    return width && length ? { width, length } : null;
  };
  /** How the ticked parts of a group fit its stock. */
  const fits = useMemo(
    () =>
      Object.fromEntries(
        from.groups.map((g) => {
          const sheet = sheetOf(g);
          const parts = g.parts.filter((p) => !off.has(p.key));
          if (!sheet || parts.length === 0) return [g.key, null];
          const r = layOut(parts, sheet, { gap, edge });
          return [g.key, typeof r === 'string' ? { error: `${r} doesn’t fit` } : { sheets: r.sheets }];
        }),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [from, off, sizes, gap, edge],
  );
  const keys = [...from.groups.flatMap((g) => g.parts), ...from.sketches].map((x) => x.key);
  const picked = new Set(keys.filter((k) => !off.has(k)));
  const half = from.groups.some((g) => !!sizes[g.key]?.width !== !!sizes[g.key]?.length);

  const add = () => {
    const sheets = Object.fromEntries(from.groups.flatMap((g) => (sheetOf(g) ? [[g.key, sheetOf(g)!]] : [])));
    const cmd = importCommand(doc, from, { picked, sheets, spacing: { gap, edge }, stock });
    if (typeof cmd === 'string') setError(cmd);
    else onAdd(cmd);
  };
  const size = (g: ImportGroup, side: 'width' | 'length', label: string) => (
    <OptField
      label={`${groupName(g, u)} stock ${side}`}
      value={sizes[g.key]?.[side] ? formatLength(sizes[g.key]![side]!, u, false) : ''}
      placeholder={label}
      kind="length"
      accept={above}
      onValue={(v) => {
        setError(null);
        setSizes((s) => ({ ...s, [g.key]: { ...s[g.key], [side]: v } }));
      }}
    />
  );

  return (
    <div className="modal-back">
      <div ref={box} tabIndex={-1} className="modal fusion" role="dialog" aria-modal="true" aria-labelledby="fusion-title">
        <div id="fusion-title" className="strong">
          {from.name || 'From Fusion'}
        </div>
        <div className="fusion-list">
          {from.groups.map((g) => {
            const on = g.parts.filter((p) => !off.has(p.key)).length;
            const fit = fits[g.key];
            return (
              <section key={g.key} aria-label={groupName(g, u)}>
                <div className="fusion-head">
                  <label>
                    <input
                      type="checkbox"
                      checked={on === g.parts.length}
                      ref={(el) => {
                        if (el) el.indeterminate = on > 0 && on < g.parts.length;
                      }}
                      onChange={(e) => toggle(g.parts.map((p) => p.key), e.target.checked)}
                    />
                    <span className="strong">{groupName(g, u)}</span>
                  </label>
                  <span className="grow" />
                  <span className="muted">Stock</span>
                  {size(g, 'width', 'Width (X)')}
                  <span className="muted">×</span>
                  {size(g, 'length', 'Depth (Y)')}
                </div>
                {fit && ('error' in fit ? <div className="form-error">{fit.error}</div> : <div className="muted fusion-fit">{fit.sheets === 1 ? '1 sheet' : `${fit.sheets} sheets`}</div>)}
                <ul>
                  {g.parts.map((p) => (
                    <li key={p.key}>
                      <label>
                        <input type="checkbox" checked={!off.has(p.key)} onChange={(e) => toggle([p.key], e.target.checked)} />
                        <span>{p.name}</span>
                      </label>
                      <span className="grow" />
                      <span className="muted">
                        {formatLength(p.part.width, u)} × {formatLength(p.part.length, u)}
                      </span>
                      {p.part.notes.map((n) => (
                        <div key={n} className="fusion-note">
                          {n}
                        </div>
                      ))}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          {from.sketches.length > 0 && (
            <section aria-label="Sketches">
              <div className="fusion-head strong">Sketches</div>
              <ul>
                {from.sketches.map((s) => (
                  <li key={s.key}>
                    <label>
                      <input type="checkbox" checked={!off.has(s.key)} onChange={(e) => toggle([s.key], e.target.checked)} />
                      <span>{s.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {from.refused.length > 0 && (
            <section aria-label="Not imported">
              <div className="fusion-head strong">Not imported</div>
              <ul>
                {from.refused.map((r, i) => (
                  <li key={i}>
                    <span>{r.name}</span>
                    <span className="grow" />
                    <span className="muted">{r.reason}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        {from.groups.length > 0 && (
          <div className="form-row fusion-space">
            <span className="form-label">Edge</span>
            <LengthField label="Edge margin" mm={edge} units={u} accept={notBelow} onValue={setEdge} />
            <span className="form-label">Gap</span>
            <LengthField label="Gap" mm={gap} units={u} accept={notBelow} onValue={setGap} />
          </div>
        )}
        {error && <div className="form-error">{error}</div>}
        <div className="modal-foot gap">
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn pri" disabled={picked.size === 0 || half || Object.values(fits).some((f) => f && 'error' in f)} onClick={add}>
            Import
          </button>
        </div>
      </div>
    </div>
  );
}
