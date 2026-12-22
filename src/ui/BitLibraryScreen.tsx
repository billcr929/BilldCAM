// The bit library: every bit on the left, grouped by type and smallest first;
// the picked bit's size, its starting values and the user's numbers for each
// material on the right.
// Edits stay in a draft until OK. Opened from a toolpath, it also picks its bit.

import { useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Material, Tool, ToolType } from '../core/model';
import { formatLength, type Units } from '../core/units';
import { addBit, copyBit, cutOf, isLastEndMill, jobOnlyBits, keepBit, needsNumbers, removeBit, setCut, setStart, updateBit, type BitLibrary, type BitPatch } from '../cam/bitLibrary';
import { TOOL_TYPES, toolGroups } from '../cam/materials';
import { BoxNamesContext, CutFields, LengthField, NumField, TextField, above, between, whole } from './fields';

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
    const text = `${t.name} t${t.number} ${formatLength(t.diameter, u)} ${t.notes ?? ''} ${TOOL_TYPES.find(([v]) => v === t.type)![1]}`.toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const groups = toolGroups(draft.tools.filter(matches));
  const extra = job ? jobOnlyBits(draft, job) : [];
  const jobBits = extra.filter(matches);
  const bit = draft.tools.find((t) => t.id === picked);
  const jobBit = bit ? undefined : extra.find((t) => t.id === picked);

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
        <span className="lib-warn">{needsNumbers(t, cut) ? 'No numbers' : ''}</span>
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
        if (draft === library && !typing) props.onCancel();
      }}
    >
      <div className="lib-head">
        <span className="cam-title">Bit library</span>
        {pickFor && <span className="muted">Bit for {pickFor.name}</span>}
      </div>
      <div className="lib-main">
        <div className="lib-side">
          <div className="lib-tools">
            <input className="fld grow" type="search" aria-label="Search bits" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
            <select className="fld" aria-label="New bit" value="" onChange={(e) => e.target.value && made(addBit(draft, e.target.value as ToolType))}>
              <option value="">New…</option>
              {TOOL_TYPES.map(([v, label]) => (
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
                    {TOOL_TYPES.find(([v]) => v === jobBit.type)![1]} · ⌀ {formatLength(jobBit.diameter, u)} · T{jobBit.number}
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
        <span className="grow muted">{draft.tools.length === 1 ? '1 bit' : `${draft.tools.length} bits`}</span>
        {wrong && (
          <span className="lib-warn" role="alert">
            {wrong}
          </span>
        )}
        <button className="btn" onClick={props.onCancel}>
          Cancel
        </button>
        <button className={'btn' + (pickFor ? '' : ' pri')} onClick={() => props.onSave(draft)}>
          OK
        </button>
        {pickFor && (
          <button className="btn pri" disabled={!bit && !jobBit} onClick={() => props.onSave(draft, picked!)}>
            Use this bit
          </button>
        )}
      </div>
    </dialog>
    </BoxNamesContext.Provider>
  );
}

function BitForm(props: { units: Units; bit: Tool; lib: BitLibrary; nameBox: RefObject<HTMLDivElement | null>; onChange(p: BitPatch): void }) {
  const { units: u, bit: t, lib, onChange } = props;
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
          {TOOL_TYPES.map(([v, label]) => (
            <option key={v} value={v} disabled={last && v !== 'flat'}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <span className="form-label">Diameter</span>
        <LengthField label="Diameter" mm={t.diameter} units={u} accept={above} onValue={(v) => onChange({ diameter: v })} />
        <span className="muted">{u}</span>
      </div>
      {t.type === 'vbit' && (
        <div className="form-row">
          <span className="form-label">Angle</span>
          <NumField label="Angle" value={String(t.angle)} kind="number" accept={between(0, 180)} onValue={(v) => onChange({ angle: v })} />
          <span className="muted">°</span>
        </div>
      )}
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

/** The bit's outline, to tell types and angles apart at a glance. Not to scale between bits. */
function BitPicture({ bit, units }: { bit: Tool; units: Units }) {
  const r = 22;
  const bottom = 128;
  const half = ((bit.angle ?? 60) * Math.PI) / 360;
  const tip = Math.min(80, r / Math.tan(half));
  const body =
    bit.type === 'flat'
      ? `M${50 - r} 52 V${bottom} H${50 + r} V52 Z`
      : bit.type === 'ball'
        ? `M${50 - r} 52 V${bottom - r} A${r} ${r} 0 0 0 ${50 + r} ${bottom - r} V52 Z`
        : `M${50 - r} ${Math.min(52, bottom - tip)} V${bottom - tip} L50 ${bottom} L${50 + r} ${bottom - tip} V${Math.min(52, bottom - tip)} Z`;
  return (
    <svg className="lib-pic" viewBox="0 0 100 160" role="img" aria-label={`${bit.name} shape`}>
      <rect x={38} y={6} width={24} height={50} className="shank" />
      <path d={body} className="cutter" />
      <path d={`M${50 - r} 136 v8 M${50 + r} 136 v8 M${50 - r} 140 h${2 * r}`} className="dim" />
      <text x={50} y={156} textAnchor="middle">
        {formatLength(bit.diameter, units)}
      </text>
    </svg>
  );
}
