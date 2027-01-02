// The Variables list in the side panel: a name, what it is worth, and whether
// it is a length or a plain number. Any number box can use the name.

import { useRef, useState } from 'react';
import type { Command } from '../core/commands';
import type { BilldDocument, Variable } from '../core/model';
import { fromMm, type Units } from '../core/units';
import { checkName } from '../core/variables';
import { redBox, useBoxText, useRefused } from './fields';
import { Icon } from './icons';

interface Props {
  doc: BilldDocument;
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
  tableOpen: boolean;
  onTable(): void;
}

/** Shown with no padding zeros, and finer than sizes elsewhere: 1/16 is 0.0625. */
export function worth(v: Variable, units: Units): string {
  return String(+(v.kind === 'length' ? fromMm(v.value, units) : v.value).toFixed(units === 'mm' && v.kind === 'length' ? 3 : 4));
}

export function Variables({ doc, dispatch, onError, tableOpen, onTable }: Props) {
  const [adding, setAdding] = useState(false);
  /** Returns why the change can't be made, or null when it went in. */
  const send = (cmd: Command) => {
    const err = dispatch(cmd);
    if (err) onError(err);
    return err;
  };
  return (
    <>
      <div className="sec-head sec-border">
        <span className="lbl">Variables</span>
        <div className="sec-actions">
          <button className={'ib' + (tableOpen ? ' on' : '')} onClick={onTable} aria-label="Parameter table" aria-pressed={tableOpen} title="Parameter table">
            <Icon name="table" />
          </button>
          <button className="ib" onClick={() => setAdding(true)} aria-label="Add variable" title="Add variable">
            <Icon name="plus" width={2} />
          </button>
        </div>
      </div>
      {doc.variables.length === 0 && !adding && <div className="empty">None</div>}
      <ul className="layer-list" aria-label="Variables">
        {doc.variables.map((v) => (
          <VariableRow key={v.id} v={v} units={doc.units} send={send} />
        ))}
        {adding && <NewVariable doc={doc} send={send} onDone={() => setAdding(false)} />}
      </ul>
    </>
  );
}

function VariableRow({ v, units, send }: { v: Variable; units: Units; send(cmd: Command): string | null }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(v.name);
  const shown = v.expr ?? worth(v, units);
  const [text, setText] = useBoxText(shown);
  const [refused, setRefused] = useRefused(text);
  const commitName = () => {
    setNaming(false);
    if (name.trim() && name.trim() !== v.name) send({ type: 'updateVariable', id: v.id, name });
  };
  const commit = () => {
    const why = text.trim() && text.trim() !== shown ? send({ type: 'updateVariable', id: v.id, text }) : null;
    if (why) setRefused(why);
    else setText(shown);
  };
  return (
    <li data-testid={`variable-${v.name}`}>
      <div className="row layer-row var-row">
        {naming ? (
          <input
            className="fld layer-name-input"
            autoFocus
            aria-label="Variable name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                setName(v.name);
                setNaming(false);
              }
            }}
          />
        ) : (
          <button
            className="layer-name"
            title={v.name}
            onDoubleClick={() => {
              setName(v.name);
              setNaming(true);
            }}
          >
            {v.name}
          </button>
        )}
        <input
          className={'fld num' + (v.expr ? ' expr' : '')}
          aria-label={v.name}
          value={text}
          title={v.expr}
          {...redBox(refused)}
          onChange={(e) => setText(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={() => !refused && commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') setText(shown);
          }}
        />
        <select className="fld" aria-label={`Unit of ${v.name}`} value={v.kind} onChange={(e) => send({ type: 'updateVariable', id: v.id, kind: e.target.value as Variable['kind'] })}>
          <option value="length">{units}</option>
          <option value="number">none</option>
        </select>
        <button className="ib hover-only" onClick={() => send({ type: 'deleteVariable', id: v.id })} aria-label={`Delete ${v.name}`}>
          <Icon name="trash" size={14} color="#8A929C" />
        </button>
      </div>
      {v.expr && (
        <div className="var-worth">
          = {worth(v, units)}
          {v.kind === 'length' ? ` ${units}` : ''}
        </div>
      )}
    </li>
  );
}

/** The row for a new variable: type a name and a value, or "wall = 0.375" in the name box. */
function NewVariable({ doc, send, onDone }: { doc: BilldDocument; send(cmd: Command): string | null; onDone(): void }) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [refused, setRefused] = useRefused(`${name}\n${text}`);
  const wrongName = refused !== null && checkName(doc, name.split('=')[0]!.trim()) !== null;
  // Removing the row takes the focus away, which must not add it a second time.
  const closed = useRef(false);
  const close = () => {
    closed.current = true;
    onDone();
  };
  const add = () => {
    const [left, ...right] = name.split('=');
    const value = right.length ? right.join('=') : text;
    if (!left!.trim() || !value.trim()) return;
    const why = send({ type: 'addVariable', name: left!, text: value });
    if (why) setRefused(why);
    else close();
  };
  return (
    <li
      onBlur={(e) => {
        // Leaving the row with both boxes filled adds it; leaving it empty drops it.
        if (closed.current || e.currentTarget.contains(e.relatedTarget)) return;
        if (!name.trim() && !text.trim()) close();
        else if (!refused) add();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close();
        if (e.key !== 'Enter') return;
        const boxes = e.currentTarget.querySelectorAll('input');
        if (e.target === boxes[0] && !text.trim() && !name.includes('=')) boxes[1]?.focus();
        else add();
      }}
    >
      <div className="row layer-row var-row">
        <input className="fld layer-name-input" autoFocus aria-label="New variable name" placeholder="Name" {...redBox(wrongName || name.includes('=') ? refused : null)} value={name} onChange={(e) => setName(e.target.value)} />
        <input className="fld num" aria-label="New variable value" placeholder="Value" {...redBox(wrongName || name.includes('=') ? null : refused)} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
    </li>
  );
}
