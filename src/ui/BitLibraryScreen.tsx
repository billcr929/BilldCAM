// The bit library: every bit on the left, grouped by type and smallest first;
// the picked bit's size, its starting values and the user's numbers for each
// material on the right.
// Edits stay in a draft until OK. Opened from a toolpath, it also picks its bit.

import { Fragment, useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Material, ShapePoint, Tool, ToolType } from '../core/model';
import { formatLength, type Units } from '../core/units';
import { addBit, copyBit, cutOf, isLastEndMill, jobOnlyBits, keepBit, needsNumbers, removeBit, setCut, setStart, updateBit, type BitLibrary, type BitPatch } from '../cam/bitLibrary';
import { BITS_EXTENSION, readBitFile, writeBits, type BitFile } from '../cam/bitFiles';
import { toolGroups } from '../cam/materials';
import { BIT_TYPES, MAX_POINTS, REACH_SIZES, bitOutline, bitTypeLabel, checkBit } from '../core/bits';
import { BitImport } from './BitImport';
import { BoxNamesContext, CutFields, LengthField, NumField, OptLength, TextField, above, errorFor, notBelow, whole } from './fields';
import { baseName, openBytes, saveFiles } from './platform';
import { BASIC_BITS, SectionsContext } from './sections';

interface Props {
  units: Units;
  library: BitLibrary;
  /** The open job's material, with the job's own copy of its bits. */
  job: Material | null;
  /** The toolpath a bit is being picked for, and the bit it has now. */
  pickFor: { name: string; toolId: string } | null;
  onCancel(): void;
  /** Keep the library; `picked` is the bit for the toolpath. */
  onSave(lib: BitLibrary, picked?: string): void;
}

/** The material choice that shows the bit's starting values. */
const START = 'start';

export function BitLibraryScreen(props: Props) {
  const { units: u, library, job, pickFor } = props;
  const more = useContext(SectionsContext).has('bits');
  const [draft, setDraft] = useState(library);
  /** What is wrong with the last number typed. Shown here: this screen covers the app's own messages. */
  const [wrong, setWrong] = useState<string | null>(null);
  useEffect(() => setWrong(null), [draft]);
  const outer = useContext(BoxNamesContext);
  const names = useMemo(() => ({ ...outer, onError: setWrong }), [outer]);
  const [materialId, setMaterialId] = useState(() => (library.materials.some((m) => m.id === job?.id) ? job!.id : START));
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<string | null>(() => pickFor?.toolId ?? toolGroups(library.tools)[0]?.tools[0]?.id ?? null);
  const dialog = useRef<HTMLDialogElement>(null);
  const nameBox = useRef<HTMLDivElement>(null);
  /** Set when a bit was just made, to put the cursor in its name. */
  const [named, setNamed] = useState<string | null>(null);

  useEffect(() => {
    const d = dialog.current!;
    if (!d.open) d.showModal();
  }, []);
  useEffect(() => {
    if (named) nameBox.current?.querySelector('input')?.select();
  }, [named]);

  const material = draft.materials.find((m) => m.id === materialId);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (t: Tool) => {
    const text = `${t.name} t${t.number} ${formatLength(t.diameter, u)} ${t.notes ?? ''} ${bitTypeLabel(t.type)}`.toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const groups = toolGroups(draft.tools.filter(matches));
  const extra = job ? jobOnlyBits(draft, job) : [];
  const jobBits = extra.filter(matches);
  const bit = draft.tools.find((t) => t.id === picked);
  const jobBit = bit ? undefined : extra.find((t) => t.id === picked);

  const [incoming, setIncoming] = useState<{ name: string; file: BitFile } | null>(null);
  const [message, setMessage] = useState('');
  const bad = draft.tools.find((t) => checkBit(t));
  const importBits = async () => {
    setMessage('');
    try {
      const f = await openBytes({ name: 'Bit library', extensions: [BITS_EXTENSION, 'tools', 'json'] });
      if (!f) return;
      const file = await readBitFile(f.data);
      if (typeof file === 'string') setMessage(`${baseName(f.path)}: ${file}`);
      else setIncoming({ name: baseName(f.path), file });
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };
  const exportBits = async () => {
    setMessage('');
    try {
      const where = await saveFiles([{ name: `bits.${BITS_EXTENSION}`, text: writeBits(draft) }], { name: 'BilldCAM bits', extensions: [BITS_EXTENSION] }, '');
      if (where) setMessage(`Saved ${where}`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };

  const made = (r: { lib: BitLibrary; id: string }) => {
    setDraft(r.lib);
    setSearch('');
    setPicked(r.id);
    setNamed(r.id);
  };
  const remove = (id: string) => {
    // Move to the next bit in the list, or the one before it at the end.
    const order = toolGroups(draft.tools).flatMap((g) => g.tools.map((t) => t.id));
    const i = order.indexOf(id);
    setDraft(removeBit(draft, id));
    setPicked(order[i + 1] ?? order[i - 1] ?? null);
  };

  const row = (t: Tool, inJob: boolean) => {
    const cut = cutOf(inJob ? job! : material, t.id);
    return (
      <button key={t.id} className={'lib-row' + (t.id === picked ? ' on' : '')} aria-pressed={t.id === picked} aria-label={t.name} onClick={() => setPicked(t.id)}>
        <span className="lib-name">{t.name}</span>
        <span className="lib-warn">{checkBit(t) ? 'Check sizes' : needsNumbers(t, cut) ? 'No numbers' : ''}</span>
        <span className="lib-dia">⌀ {formatLength(t.diameter, u)}</span>
        <span className="lib-no">T{t.number}</span>
      </button>
    );
  };

  return (
    <BoxNamesContext.Provider value={names}>
    <dialog
      ref={dialog}
      className="lib"
      aria-label="Bit library"
      onCancel={(e) => {
        // Escape never throws edits away. In a box it undoes the typing; the empty search box, focused at the start, doesn't count.
        e.preventDefault();
        const at = document.activeElement;
        const typing = (at instanceof HTMLInputElement && !(at.type === 'search' && !search)) || at instanceof HTMLTextAreaElement;
        if (incoming) setIncoming(null);
        else if (draft === library && !typing) props.onCancel();
      }}
    >
      <div className="lib-head">
        <span className="cam-title">Bit library</span>
        {pickFor && <span className="muted">Bit for {pickFor.name}</span>}
      </div>
      {incoming && (
        <BitImport
          units={u}
          name={incoming.name}
          file={incoming.file}
          lib={draft}
          onCancel={() => setIncoming(null)}
          onAdd={(next, n) => {
            setDraft(next);
            setSearch('');
            setIncoming(null);
            setMessage(n === 1 ? '1 bit imported' : `${n} bits imported`);
          }}
        />
      )}
      {!incoming && (<>
      <div className="lib-main">
        <div className="lib-side">
          <div className="lib-tools">
            <input className="fld grow" type="search" aria-label="Search bits" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
            <select className="fld" aria-label="New bit" value="" onChange={(e) => e.target.value && made(addBit(draft, e.target.value as ToolType))}>
              <option value="">New…</option>
              {BIT_TYPES.filter((b) => more || BASIC_BITS.has(b.type)).map(({ type: v, label }) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="lib-list" role="group" aria-label="Bits">
            {groups.map((g) => (
              <div key={g.type} role="group" aria-label={g.label}>
                <div className="lib-group">{g.label}</div>
                {g.tools.map((t) => row(t, false))}
              </div>
            ))}
            {jobBits.length > 0 && (
              <div role="group" aria-label="This job only">
                <div className="lib-group">This job only</div>
                {jobBits.map((t) => row(t, true))}
              </div>
            )}
            {groups.length === 0 && jobBits.length === 0 && <div className="empty">No bits found</div>}
          </div>
        </div>
        <div className="lib-detail" key={picked ?? ''}>
          {bit && (
            <>
              <div className="lib-cols">
                <BitForm units={u} bit={bit} lib={draft} nameBox={nameBox} onChange={(p) => setDraft(updateBit(draft, bit.id, p))} />
                <BitPicture bit={bit} units={u} />
              </div>
              <div className="lib-numbers">
                <span className="lbl">Cutting numbers</span>
                <select className="fld" aria-label="Material" value={materialId} onChange={(e) => setMaterialId(e.target.value)}>
                  <option value={START}>Starting values</option>
                  {draft.materials.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form">
                {material ? (
                  <CutFields units={u} value={cutOf(material, bit.id)} fallback={bit.start} flutes={bit.flutes} pocket onChange={(k, v) => setDraft(setCut(draft, materialId, bit.id, k, v))} />
                ) : (
                  <CutFields units={u} value={bit.start ?? {}} flutes={bit.flutes} pocket onChange={(k, v) => setDraft(setStart(draft, bit.id, k, v))} />
                )}
              </div>
              <div className="lib-actions">
                <button className="btn small" onClick={() => made(copyBit(draft, bit.id))}>
                  Copy
                </button>
                <button className="btn small" disabled={isLastEndMill(draft, bit.id)} title={isLastEndMill(draft, bit.id) ? 'The only end mill' : undefined} onClick={() => remove(bit.id)}>
                  Delete
                </button>
              </div>
            </>
          )}
          {jobBit && (
            <>
              <div className="lib-cols">
                <div className="form lib-facts">
                  <div className="strong">{jobBit.name}</div>
                  <div className="muted">
                    {bitTypeLabel(jobBit.type)} · ⌀ {formatLength(jobBit.diameter, u)} · T{jobBit.number}
                  </div>
                  <button
                    className="btn small"
                    onClick={() => {
                      const next = keepBit(draft, job!, jobBit.id);
                      if (next) setDraft(next);
                    }}
                  >
                    Add to library
                  </button>
                </div>
                <BitPicture bit={jobBit} units={u} />
              </div>
            </>
          )}
          {!bit && !jobBit && <div className="empty">No bit picked</div>}
        </div>
      </div>
      <div className="cam-foot">
        {more && (
          <>
            <button className="btn" onClick={importBits}>
              Import…
            </button>
            <button className="btn" disabled={!!bad} onClick={exportBits}>
              Export…
            </button>
          </>
        )}
        <span className="grow muted" role="status">
          {bad ? `${bad.name}: ${checkBit(bad)}` : message || (draft.tools.length === 1 ? '1 bit' : `${draft.tools.length} bits`)}
        </span>
        {wrong && (
          <span className="lib-warn" role="alert">
            {wrong}
          </span>
        )}
        <button className="btn" onClick={props.onCancel}>
          Cancel
        </button>
        <button data-saves className={'btn' + (pickFor ? '' : ' pri')} disabled={!!bad} onClick={() => props.onSave(draft)}>
          OK
        </button>
        {pickFor && (
          <button className="btn pri" disabled={!!bad || (!bit && !jobBit)} onClick={() => props.onSave(draft, picked!)}>
            Use this bit
          </button>
        )}
      </div>
      </>)}
    </dialog>
    </BoxNamesContext.Provider>
  );
}

function BitForm(props: { units: Units; bit: Tool; lib: BitLibrary; nameBox: RefObject<HTMLDivElement | null>; onChange(p: BitPatch): void }) {
  const { units: u, bit: t, lib, onChange } = props;
  const more = useContext(SectionsContext).has('bits');
  const last = isLastEndMill(lib, t.id);
  const shared = lib.tools.filter((x) => x.id !== t.id && x.number === t.number);
  return (
    <div className="form">
      <div className="form-row one" ref={props.nameBox}>
        <span className="form-label">Name</span>
        <TextField label="Bit name" value={t.name} onValue={(v) => onChange({ name: v })} />
      </div>
      <div className="form-row">
        <span className="form-label">Type</span>
        <select className="fld grow" aria-label="Bit type" value={t.type} onChange={(e) => onChange({ type: e.target.value as ToolType })}>
          {BIT_TYPES.filter((b) => more || BASIC_BITS.has(b.type) || b.type === t.type).map(({ type: v, label }) => (
            <option key={v} value={v} disabled={last && v !== 'flat'}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <SizeFields units={u} bit={t} onChange={onChange} />
      {(t.type === 'flat' || t.type === 'ball' || t.type === 'taperball') &&
        REACH_SIZES.map(([k, name]) => (
          <div key={k} className="form-row">
            <span className="form-label">{name}</span>
            <OptLength label={name} wrong={errorFor(name, checkBit(t))} mm={t[k]} units={u} onValue={(v) => onChange({ [k]: v })} />
            <span className="muted">{u === 'in' ? 'in' : 'mm'}</span>
          </div>
        ))}
      <div className="form-row">
        <span className="form-label">Flutes</span>
        <NumField label="Flutes" value={String(t.flutes)} kind="number" accept={whole(1, 8)} onValue={(v) => onChange({ flutes: v })} />
      </div>
      <div className="form-row">
        <span className="form-label">Tool no.</span>
        <NumField label="Tool number" value={String(t.number)} kind="number" accept={whole(1, 999)} onValue={(v) => onChange({ number: v })} />
        {shared.length > 0 && <span className="lib-shared">Also {shared.map((x) => x.name).join(', ')}</span>}
      </div>
      <div className="form-row">
        <span className="form-label">Notes</span>
        <Notes value={t.notes ?? ''} onValue={(v) => onChange({ notes: v })} />
      </div>
    </div>
  );
}

function Notes({ value, onValue }: { value: string; onValue(v: string): void }) {
  const [text, setText] = useState(value);
  return (
    <textarea
      className="fld grow lib-notes"
      aria-label="Notes"
      rows={2}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onValue(text)}
      onKeyDown={(e) => e.key === 'Escape' && setText(value)}
    />
  );
}

/** A drill may be flat, 180°. What else an angle can't be depends on the type: checkBit says. */
const degreesOk = (v: number) => (v > 0 && v <= 180 ? v : 'Must be between 0 and 180');

/** The sizes that describe each type. */
function SizeFields({ units: u, bit: t, onChange }: { units: Units; bit: Tool; onChange(p: BitPatch): void }) {
  const length = (label: string, key: 'diameter' | 'tip' | 'radius') => (
    <div className="form-row">
      <span className="form-label">{label}</span>
      <LengthField label={label} wrong={errorFor(label, checkBit(t))} mm={t[key]!} units={u} accept={above} onValue={(v) => onChange({ [key]: v })} />
      <span className="muted">{u}</span>
    </div>
  );
  const degrees = (label: string, key: 'angle' | 'taper', unit = '°') => (
    <div className="form-row">
      <span className="form-label">{label}</span>
      <NumField label={label} wrong={errorFor(label, checkBit(t))} value={String(t[key])} kind="number" accept={degreesOk} onValue={(v) => onChange({ [key]: v })} />
      <span className="muted">{unit}</span>
    </div>
  );
  switch (t.type) {
    case 'flat':
    case 'ball':
      return length('Diameter', 'diameter');
    case 'bullnose':
      return (
        <>
          {length('Diameter', 'diameter')}
          {length('Corner radius', 'radius')}
        </>
      );
    case 'taperball':
      return (
        <>
          {length('Diameter', 'diameter')}
          {length('Tip diameter', 'tip')}
          {degrees('Taper', 'taper', '° per side')}
        </>
      );
    case 'vbit':
      return (
        <>
          {length('Diameter', 'diameter')}
          {degrees('Angle', 'angle')}
        </>
      );
    case 'flatv':
      return (
        <>
          {length('Diameter', 'diameter')}
          {length('Tip width', 'tip')}
          {degrees('Angle', 'angle')}
        </>
      );
    case 'roundover':
      return (
        <>
          {length('Radius', 'radius')}
          {length('Tip diameter', 'tip')}
        </>
      );
    case 'drill':
      return (
        <>
          {length('Diameter', 'diameter')}
          {degrees('Point angle', 'angle')}
        </>
      );
    case 'custom':
      return <ShapeTable units={u} shape={t.shape!} onChange={(shape) => onChange({ shape })} />;
  }
}

/** A custom bit's edge as a table: how high above the tip, and how wide there. */
function ShapeTable({ units: u, shape, onChange }: { units: Units; shape: readonly ShapePoint[]; onChange(s: readonly ShapePoint[]): void }) {
  const set = (i: number, p: Partial<ShapePoint>) => onChange(shape.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const last = shape[shape.length - 1]!;
  return (
    <div className="shape-table" role="group" aria-label="Shape">
      <span className="muted">Height ({u})</span>
      <span className="muted">Diameter ({u})</span>
      <span />
      {shape.map((p, i) => (
        <Fragment key={i}>
          <LengthField label={`Height ${i + 1}`} mm={p.h} units={u} disabled={i === 0} wrong={i > 0 && p.h < shape[i - 1]!.h ? 'Heights must go up from the tip' : undefined} accept={notBelow} onValue={(h) => set(i, { h })} />
          <LengthField label={`Diameter ${i + 1}`} mm={p.d} units={u} accept={notBelow} onValue={(d) => set(i, { d })} />
          <button className="btn small" aria-label={`Remove point ${i + 1}`} disabled={i === 0 || shape.length <= 2} onClick={() => onChange(shape.filter((_, j) => j !== i))}>
            ×
          </button>
        </Fragment>
      ))}
      <button className="btn small" disabled={shape.length >= MAX_POINTS} onClick={() => onChange([...shape, { h: last.h + (u === 'in' ? 1.5875 : 1), d: last.d }])}>
        Add point
      </button>
    </div>
  );
}

/** The bit's outline, true to its own sizes. Bits are not to scale with each other. */
function BitPicture({ bit, units }: { bit: Tool; units: Units }) {
  if (checkBit(bit)) return <div className="lib-pic" />;
  const bottom = 128;
  const edge = bitOutline(bit);
  const top = Math.max(...edge.map(([, h]) => h));
  const R = bit.diameter / 2;
  // As big as fits in 44 across and 84 up.
  const k = Math.min(22 / R, top > 0 ? 84 / top : Infinity);
  const r = R * k;
  const right = edge.map(([x, h]) => [50 + x * k, bottom - h * k] as const);
  // Flutes carry on up from the edge, to the shank.
  const upTo = Math.min(52, bottom - top * k);
  const end = right[right.length - 1]![0];
  const pts = [...right, [end, upTo] as const];
  const body = `M${[...pts, ...pts.map(([x, y]) => [100 - x, y] as const).reverse()].map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join(' L')} Z`;
  const shank = Math.min(12, Math.max(3, end - 50));
  return (
    <svg className="lib-pic" viewBox="0 0 100 160" role="img" aria-label={`${bit.name} shape`}>
      <rect x={50 - shank} y={6} width={2 * shank} height={upTo - 2} className="shank" />
      <path d={body} className="cutter" />
      <path d={`M${50 - r} 136 v8 M${50 + r} 136 v8 M${50 - r} 140 h${2 * r}`} className="dim" />
      <text x={50} y={156} textAnchor="middle">
        {formatLength(bit.diameter, units)}
      </text>
    </svg>
  );
}
