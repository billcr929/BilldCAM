// What a bit file holds, before any of it goes into the library: tick the bits
// to take. It shows in place of the bit list, and nothing is kept until the
// library's own OK.

import { useMemo, useState } from 'react';
import { bitTypeLabel } from '../core/bits';
import { formatLength, type Units } from '../core/units';
import { addBits, matchBit, type BitFile, type Choice } from '../cam/bitFiles';
import type { BitLibrary } from '../cam/bitLibrary';

export function BitImport(props: { units: Units; name: string; file: BitFile; lib: BitLibrary; onCancel(): void; onAdd(lib: BitLibrary, count: number): void }) {
  const { units: u, file, lib } = props;
  const matches = useMemo(() => file.bits.map((f) => matchBit(lib, f)), [file, lib]);
  // A bit the user hasn't changed gives way to the file's; one they have is kept beside it.
  const wanted = (i: number): Choice => {
    const m = matches[i]!;
    return m.kind === 'differs' && !m.touched ? 'replace' : 'add';
  };
  const open = file.bits.map((_, i) => i).filter((i) => matches[i]!.kind !== 'same');
  const [take, setTake] = useState<ReadonlySet<number>>(() => new Set(open));
  const [ways, setWays] = useState<ReadonlyMap<number, Choice>>(new Map());
  const way = (i: number) => ways.get(i) ?? wanted(i);
  const toggle = (i: number) => {
    const next = new Set(take);
    if (!next.delete(i)) next.add(i);
    setTake(next);
  };
  return (
    <>
      <div className="lib-import" role="group" aria-label="Import bits">
        <label className="imp-row imp-head">
          <input type="checkbox" aria-label="All bits" disabled={open.length === 0} checked={open.length > 0 && take.size === open.length} onChange={() => setTake(take.size === open.length ? new Set() : new Set(open))} />
          <span className="lib-name">{props.name}</span>
        </label>
        {file.bits.map((f, i) => {
          const m = matches[i]!;
          const t = f.tool;
          return (
            <div key={i} className={'imp-row' + (m.kind === 'same' ? ' off' : '')} data-testid="import-row">
              <input type="checkbox" aria-label={t.name} disabled={m.kind === 'same'} checked={take.has(i)} onChange={() => toggle(i)} />
              <span className="lib-name">{t.name}</span>
              {f.note && <span className="imp-note">{f.note}</span>}
              {m.kind === 'same' && <span className="imp-note">Already in library</span>}
              {m.kind === 'differs' && (
                <select className="fld" aria-label={`${t.name}: in library with different settings`} disabled={!take.has(i)} value={way(i)} onChange={(e) => setWays(new Map(ways).set(i, e.target.value as Choice))}>
                  <option value="add">Keep both</option>
                  <option value="replace">Replace mine</option>
                </select>
              )}
              <span className="imp-type">{bitTypeLabel(t.type)}</span>
              <span className="lib-dia">⌀ {formatLength(t.diameter, u)}</span>
              <span className="lib-no">{t.number ? `T${t.number}` : ''}</span>
            </div>
          );
        })}
        {file.bits.length === 0 && <div className="empty">No bits BilldCAM can use</div>}
        {file.skipped.length > 0 && (
          <div role="group" aria-label="Not imported">
            <div className="lib-group">Not imported</div>
            {file.skipped.map((s, i) => (
              <div key={i} className="imp-row">
                <span className="lib-name">{s.name}</span>
                <span className="imp-why">{s.why}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="cam-foot">
        <span className="grow" />
        <button className="btn" onClick={props.onCancel}>
          Back
        </button>
        <button className="btn pri" disabled={take.size === 0} onClick={() => props.onAdd(addBits(lib, file, new Map([...take].map((i) => [i, way(i)]))), take.size)}>
          {take.size === 1 ? 'Import 1 bit' : `Import ${take.size} bits`}
        </button>
      </div>
    </>
  );
}
