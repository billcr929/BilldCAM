// The bars for the Constrain and Fillet tools, over the top left of the 2D view.

import { byDiameter } from '../core/fillets';
import type { CornerKind } from '../core/model';
import { CONSTRAINT_BUTTONS } from './constraintKinds';
import { Icon } from './icons';
import type { SketchTools } from './useSketchTools';
import { redBox } from './fields';

export function ConstrainBar({ tools }: { tools: SketchTools }) {
  return (
    <div className="tool-opts con-bar" role="group" aria-label="Constrain">
      {CONSTRAINT_BUTTONS.map((b) => (
        <button
          key={b.id}
          className={'tb con' + (tools.button?.id === b.id ? ' on' : '')}
          aria-pressed={tools.button?.id === b.id}
          disabled={!tools.canUse(b)}
          title={b.label}
          onClick={() => tools.press(b)}
        >
          <Icon name={b.icon} size={16} />
          <span>{b.label}</span>
        </button>
      ))}
      <button className="btn small" onClick={tools.stop}>
        Close
      </button>
    </div>
  );
}

const KINDS: readonly [CornerKind, string][] = [
  ['fillet', 'Fillet'],
  ['chamfer', 'Chamfer'],
  ['dogbone', 'Dog bone'],
  ['tbone', 'T-bone'],
];

export function CornerBar({ tools }: { tools: SketchTools }) {
  const { form, setForm } = tools;
  const label = form.kind === 'fillet' ? 'Radius' : byDiameter(form.kind) ? 'Bit diameter' : 'Distance';
  const n = form.points.size;
  return (
    <div className="tool-opts" role="group" aria-label="Corners">
      <div className="seg-group" role="group" aria-label="Corner type">
        {KINDS.map(([kind, name]) => (
          <button key={kind} className={'seg' + (form.kind === kind ? ' on' : '')} aria-pressed={form.kind === kind} onClick={() => setForm((f) => ({ ...f, kind }))}>
            {name}
          </button>
        ))}
      </div>
      <label>
        {label}
        <input
          className="fld num"
          aria-label={label}
          autoFocus
          data-keys="box"
          onFocus={(e) => e.target.select()}
          {...redBox(tools.cornerError)}
          value={form.size}
          onChange={(e) => setForm((f) => ({ ...f, size: e.target.value }))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              tools.applyCorners();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              tools.stop();
            }
          }}
        />
      </label>
      {form.kind === 'tbone' && (
        <div className="seg-group" role="group" aria-label="Cut into">
          {(['long', 'short'] as const).map((into) => (
            <button key={into} className={'seg' + (form.into === into ? ' on' : '')} aria-pressed={form.into === into} onClick={() => setForm((f) => ({ ...f, into }))}>
              {into === 'long' ? 'Long side' : 'Short side'}
            </button>
          ))}
        </div>
      )}
      <span className="muted">{n === 1 ? '1 corner' : `${n} corners`}</span>
      {tools.cornerError && <span className="opts-error">{tools.cornerError}</span>}
      <span className="opts-sep" />
      <button className="btn small pri" data-keys="ok" disabled={!tools.canApplyCorners} onClick={tools.applyCorners}>
        Apply
      </button>
      {form.id && (
        <button className="btn small" onClick={tools.removeCorners}>
          Remove
        </button>
      )}
      <button className="btn small" onClick={tools.stop}>
        Close
      </button>
    </div>
  );
}
