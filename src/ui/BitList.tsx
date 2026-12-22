// The material's bits in stock setup: grouped by type, smallest first. Each
// opens to its size and the user's own cutting numbers for this material.

import { useState } from 'react';
import type { Material, Tool, ToolCut, ToolType } from '../core/model';
import { formatLength, type Units } from '../core/units';
import { TOOL_TYPES, toolGroups } from '../cam/materials';
import { CutFields, LengthField, NumField, TextField } from './fields';

export function BitList({ units: u, material: m, onChange }: { units: Units; material: Material; onChange(m: Material): void }) {
  const [open, setOpen] = useState<string | null>(null);
  const setTool = (id: string, patch: Partial<Tool>) => onChange({ ...m, tools: m.tools.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
  const add = () => {
    const n = Math.max(0, ...m.tools.map((t) => t.number)) + 1;
    let i = n;
    while (m.tools.some((t) => t.id === `bit${i}`)) i++;
    const t: Tool = { id: `bit${i}`, name: `Bit ${n}`, type: 'flat', diameter: 6.35, flutes: 2, number: n };
    onChange({ ...m, tools: [...m.tools, t] });
    setOpen(t.id);
  };
  const remove = (id: string) => {
    const tools = m.tools.filter((t) => t.id !== id);
    const flat = tools.filter((t) => t.type === 'flat').sort((a, b) => b.diameter - a.diameter)[0];
    if (!flat) return;
    onChange({
      ...m,
      tools,
      cuts: m.cuts.filter((c) => c.toolId !== id),
      pocketTool: m.pocketTool === id ? flat.id : m.pocketTool,
      profileTool: m.profileTool === id ? flat.id : m.profileTool,
    });
    setOpen(null);
  };
  const flats = m.tools.filter((t) => t.type === 'flat').length;
  return (
    <div className="bit-list" role="group" aria-label="Bits">
      {toolGroups(m.tools).map((g) => (
        <div key={g.type} className="bit-group">
          <div className="bit-group-head">{g.label}</div>
          {g.tools.map((t) => {
            const cut: ToolCut = m.cuts.find((c) => c.toolId === t.id) ?? { toolId: t.id };
            const isOpen = open === t.id;
            const missing = !(cut.rpm && cut.feed && cut.plunge && cut.stepdown);
            return (
              <div key={t.id} className={'bit-row' + (isOpen ? ' open' : '')}>
                <button className="bit-head" aria-expanded={isOpen} aria-label={t.name} onClick={() => setOpen(isOpen ? null : t.id)}>
                  <span className="grow">{t.name}</span>
                  <span className="muted">
                    T{t.number} · ⌀ {formatLength(t.diameter, u)}
                    {missing ? ' · no numbers' : ''}
                  </span>
                </button>
                {isOpen && (
                  <div className="form bit-edit">
                    <div className="form-row">
                      <span className="form-label">Name</span>
                      <TextField label="Bit name" value={t.name} onValue={(v) => setTool(t.id, { name: v })} />
                    </div>
                    <div className="form-row">
                      <span className="form-label">Type</span>
                      <select className="fld grow" aria-label="Bit type" value={t.type} onChange={(e) => setTool(t.id, { type: e.target.value as ToolType })}>
                        {TOOL_TYPES.map(([v, label]) => (
                          <option key={v} value={v} disabled={t.type === 'flat' && v !== 'flat' && flats < 2}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="form-row">
                      <span className="form-label">Diameter</span>
                      <LengthField label="Diameter" mm={t.diameter} units={u} onValue={(v) => v > 0 && setTool(t.id, { diameter: v })} />
                      <span className="form-label">Flutes</span>
                      <NumField label="Flutes" value={String(t.flutes)} read={(x) => (/^\d+$/.test(x.trim()) && Number(x) >= 1 && Number(x) <= 8 ? Number(x) : null)} onValue={(v) => setTool(t.id, { flutes: v })} />
                    </div>
                    {t.type === 'vbit' && (
                      <div className="form-row">
                        <span className="form-label">Angle</span>
                        <NumField label="Angle" value={String(t.angle ?? 90)} read={(x) => (Number(x) > 0 && Number(x) < 180 ? Number(x) : null)} onValue={(v) => setTool(t.id, { angle: v })} />
                        <span className="muted">°</span>
                      </div>
                    )}
                    <div className="form-row">
                      <span className="form-label">Tool no.</span>
                      <NumField label="Tool number" value={String(t.number)} read={(x) => (/^\d+$/.test(x.trim()) && Number(x) >= 1 ? Number(x) : null)} onValue={(v) => setTool(t.id, { number: v })} />
                    </div>
                    <CutFields
                      units={u}
                      value={cut}
                      flutes={t.flutes}
                      pocket
                      prefix={t.name}
                      onChange={(k, v) => {
                        const next: Record<string, unknown> = { ...cut, [k]: v };
                        if (v === undefined) delete next[k];
                        onChange({ ...m, cuts: [...m.cuts.filter((c) => c.toolId !== t.id), next as unknown as ToolCut] });
                      }}
                    />
                    <div className="form-row">
                      <span className="grow" />
                      <button className="btn small" disabled={t.type === 'flat' && flats < 2} onClick={() => remove(t.id)}>
                        Delete bit
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
      <button className="btn small" onClick={add}>
        Add bit
      </button>
    </div>
  );
}

/** The Bits screen in the CAM panel: the bit list, then Cancel / OK. */
export function BitsPanel(props: { units: Units; material: Material; onChange(m: Material): void; onCancel(): void; onOK(): void }) {
  return (
    <div className="stock-panel" role="group" aria-label="Bits setup">
      <div className="sec-head">
        <span className="lbl">Bits</span>
        <span className="muted">Numbers for {props.material.name}</span>
      </div>
      <BitList units={props.units} material={props.material} onChange={props.onChange} />
      <div className="cam-foot">
        <span className="grow" />
        <button className="btn" onClick={props.onCancel}>
          Cancel
        </button>
        <button className="btn pri" onClick={props.onOK}>
          OK
        </button>
      </div>
    </div>
  );
}
