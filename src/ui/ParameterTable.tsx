// The parameter table under the canvas: the user's variables, then every
// number in the job that can hold an equation, all editable in place while the
// drawing above follows.

import { useContext, useMemo, useState } from 'react';
import type { CamPlan } from '../cam/plan';
import type { Command } from '../core/commands';
import { evalLength, type NameLookup } from '../core/expr';
import { whoUses } from '../core/formulas';
import type { BilldDocument, Variable } from '../core/model';
import { listParameters, type Parameter } from '../core/parameters';
import { fromMm, type Units } from '../core/units';
import { checkName } from '../core/variables';
import { BoxNamesContext, NumField, redBox, useBoxText, useRefused } from './fields';
import { Icon } from './icons';
import { worth } from './Variables';

interface Props {
  doc: BilldDocument;
  /** Works out toolpath equations that use the model's values; null before stock is set up. */
  plan: CamPlan | null;
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
  onClose(): void;
}

const digits = (v: number, places: number) => String(+v.toFixed(places));

/** A parameter's value as typed, with its unit beside it. */
function show(p: Parameter, units: Units): { text: string; unit: string } {
  if (Number.isNaN(p.value)) return { text: '', unit: '' };
  if (p.kind === 'length') return { text: digits(fromMm(p.value, units), units === 'in' ? 4 : 3), unit: units };
  if (p.kind === 'rate') return { text: digits(fromMm(p.value, units), units === 'in' ? 2 : 1), unit: `${units}/min` };
  const unit = p.label === 'Spindle' ? 'rpm' : /stepover/i.test(p.label) ? '%' : /angle/i.test(p.label) ? '°' : '';
  return { text: digits(p.value, 4), unit };
}

export function ParameterTable({ doc, plan, dispatch, onError, onClose }: Props) {
  const [find, setFind] = useState('');
  const [linkedOnly, setLinkedOnly] = useState(false);
  /** Returns why the change can't be made, or null when it went in. */
  const send = (cmd: Command) => {
    const err = dispatch(cmd);
    if (err) onError(err);
    return err;
  };
  const values = plan?.values;
  const params = useMemo(
    () =>
      listParameters(doc, (t) => {
        const row = plan?.rows.find((r) => r.toolpath?.id === t.id);
        const depth = (e: string | undefined) => {
          const v = e !== undefined && values ? evalLength(e, doc.units, values) : undefined;
          return typeof v === 'number' ? v : undefined;
        };
        return { toolpath: { ...t, ...row?.spec }, startDepth: depth(t.startDepthExpr), cutDepth: depth(t.cutDepthExpr) };
      }),
    [doc, plan, values],
  );
  const q = find.trim().toLowerCase();
  const matches = (...texts: (string | undefined)[]) => !q || texts.some((t) => t?.toLowerCase().includes(q));
  const variables = doc.variables.filter((v) => matches(v.name, v.expr) && (!linkedOnly || v.expr !== undefined));
  const rows = params.filter((p) => matches(`${p.owner} ${p.label}`, p.expr) && (!linkedOnly || p.expr !== undefined));

  return (
    <section className="ptable" aria-label="Parameters">
      <div className="ptable-head">
        <span className="strong">Parameters</span>
        <input className="fld" aria-label="Find parameter" placeholder="Find" value={find} onChange={(e) => setFind(e.target.value)} />
        <label className="check">
          <input type="checkbox" checked={linkedOnly} onChange={(e) => setLinkedOnly(e.target.checked)} />
          Equations only
        </label>
        <span className="grow" />
        <button className="ib" onClick={onClose} aria-label="Close parameters" title="Close">
          <Icon name="close" width={2} />
        </button>
      </div>
      <div className="ptable-body">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Equation</th>
              <th className="r">Value</th>
              <th>Unit</th>
              <th>Used by</th>
              <th />
            </tr>
          </thead>
          <tbody aria-label="Variables">
            <tr className="ptable-group">
              <th colSpan={6}>Variables</th>
            </tr>
            {variables.map((v) => (
              <VariableRow key={v.id} v={v} doc={doc} send={send} />
            ))}
            {!q && !linkedOnly && <NewRow doc={doc} send={send} />}
          </tbody>
          {[...new Set(rows.map((p) => p.owner))].map((owner) => (
            <tbody key={owner} aria-label={owner}>
              <tr className="ptable-group">
                <th colSpan={6}>{owner}</th>
              </tr>
              {rows
                .filter((p) => p.owner === owner)
                .map((p) => (
                  <ParameterRow key={p.id} p={p} units={doc.units} values={p.model ? values : undefined} send={send} />
                ))}
            </tbody>
          ))}
        </table>
      </div>
    </section>
  );
}

function ParameterRow({ p, units, values, send }: { p: Parameter; units: Units; values: NameLookup | undefined; send(cmd: Command): string | null }) {
  const names = useContext(BoxNamesContext);
  const own = useMemo(() => (values ? { ...names, lookup: values } : names), [names, values]);
  const now = show(p, units);
  return (
    <tr data-testid={`param-${p.owner}-${p.label}`}>
      <td>{p.label}</td>
      <td>
        <BoxNamesContext.Provider value={own}>
          <NumField label={`${p.owner} ${p.label}`} kind={p.kind} value={now.text} linked expr={p.expr} onValue={(v, expr) => send(p.set(v, expr))} />
        </BoxNamesContext.Provider>
      </td>
      <td className="r">{now.text || '—'}</td>
      <td className="muted">{now.unit}</td>
      <td />
      <td />
    </tr>
  );
}

/** A box that sends what was typed as it stands, and turns red when it is refused. */
function TextBox({ label, value, placeholder, expr, onSend }: { label: string; value: string; placeholder?: string; expr?: boolean; onSend(text: string): string | null }) {
  const [text, setText] = useBoxText(value);
  const [refused, setRefused] = useRefused(text);
  /** Returns whether the box is done with. */
  const commit = (): boolean => {
    const why = text.trim() && text.trim() !== value ? onSend(text) : null;
    if (why) setRefused(why);
    else setText(value);
    return !why;
  };
  return (
    <input
      className={'fld' + (expr ? ' expr' : '')}
      aria-label={label}
      value={text}
      placeholder={placeholder}
      {...redBox(refused)}
      onChange={(e) => setText(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={() => !refused && commit()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && commit()) e.currentTarget.blur();
        if (e.key === 'Escape') setText(value);
      }}
    />
  );
}

function VariableRow({ v, doc, send }: { v: Variable; doc: BilldDocument; send(cmd: Command): string | null }) {
  const now = worth(v, doc.units);
  const users = useMemo(() => whoUses(doc, v.name).filter((u) => u !== v.name), [doc, v.name]);
  return (
    <tr data-testid={`param-${v.name}`}>
      <td>
        <TextBox label={`Name of ${v.name}`} value={v.name} onSend={(name) => send({ type: 'updateVariable', id: v.id, name })} />
      </td>
      <td>
        <TextBox label={`Equation of ${v.name}`} value={v.expr ?? now} expr={v.expr !== undefined} onSend={(text) => send({ type: 'updateVariable', id: v.id, text })} />
      </td>
      <td className="r">{now}</td>
      <td>
        <select className="fld" aria-label={`Unit of ${v.name} in table`} value={v.kind} onChange={(e) => send({ type: 'updateVariable', id: v.id, kind: e.target.value as Variable['kind'] })}>
          <option value="length">{doc.units}</option>
          <option value="number">none</option>
        </select>
      </td>
      <td className="muted users" title={users.join(', ')}>
        {users.join(', ')}
      </td>
      <td>
        <button className="ib" onClick={() => send({ type: 'deleteVariable', id: v.id })} aria-label={`Delete ${v.name} from table`}>
          <Icon name="trash" size={14} color="#8A929C" />
        </button>
      </td>
    </tr>
  );
}

/** The empty last row: a name, then a value or an equation, adds a variable. */
function NewRow({ doc, send }: { doc: BilldDocument; send(cmd: Command): string | null }) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [refused, setRefused] = useRefused(`${name}\n${text}`);
  const wrongName = refused !== null && checkName(doc, name.trim()) !== null;
  /** Returns whether the row is ready for the next one. */
  const add = (): boolean => {
    if (!name.trim() || !text.trim()) return true;
    const why = send({ type: 'addVariable', name, text });
    if (why) {
      setRefused(why);
      return false;
    }
    setName('');
    setText('');
    return true;
  };
  const keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const boxes = e.currentTarget.closest('tr')!.querySelectorAll('input');
      if (!text.trim()) return boxes[1]!.focus();
      if (add()) boxes[0]!.focus();
    }
    if (e.key === 'Escape') {
      setName('');
      setText('');
    }
  };
  return (
    <tr>
      <td>
        <input className="fld" aria-label="New parameter name" placeholder="Name" {...redBox(wrongName ? refused : null)} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={keys} />
      </td>
      <td>
        <input className="fld" aria-label="New parameter equation" placeholder="Value or equation" {...redBox(wrongName ? null : refused)} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={keys} />
      </td>
      <td colSpan={4} />
    </tr>
  );
}
