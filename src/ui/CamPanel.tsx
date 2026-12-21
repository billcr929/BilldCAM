// The permanent CAM side panel: stock summary, the toolpath list with smart CAM
// proposals waiting for OK, and Simulate / Save G-code.

import { useState, type ReactNode } from 'react';
import type { Command } from '../core/commands';
import type { BilldDocument, OpKind, Toolpath } from '../core/model';
import type { ToolpathPatch } from '../core/camCommands';
import { formatLength } from '../core/units';
import { OPS_FOR } from '../cam/recognize';
import { formatTime, totalSeconds, type CamPlan, type PlannedRow } from '../cam/plan';
import { FeedField, LengthField, NumField, Seg } from './fields';
import { Icon } from './icons';
import { zeroName } from './StockPanel';

export const OP_NAMES: Record<OpKind, string> = {
  pocket: 'Pocket',
  profileOutside: 'Profile outside',
  profileInside: 'Profile inside',
};

interface Props {
  doc: BilldDocument;
  plan: CamPlan | null;
  open: boolean;
  onToggle(): void;
  /** The stock setup, shown in place of the list while it is open. */
  stockSetup: ReactNode | null;
  onSetUpStock(): void;
  /** The row picked in the list (feature key), drawn stronger on the canvas. */
  picked: string | null;
  onPick(key: string | null): void;
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
  simulating: boolean;
  onSimulate(): void;
  onSave(): void;
}

function depthText(row: PlannedRow, doc: BilldDocument): string {
  const f = row.feature;
  if (!f) return '—';
  return f.through ? `Through (${formatLength(f.top - f.bottom, doc.units)})` : formatLength(f.top - f.bottom, doc.units);
}

export function CamPanel(props: Props) {
  const { doc, plan, open, onToggle, picked, onPick, dispatch, onError } = props;
  /** Proposals: the operation picked before OK, and which are left out. */
  const [ops, setOps] = useState<Record<string, OpKind>>({});
  const [skip, setSkip] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<string | null>(null);

  if (!open) {
    return (
      <aside className="rail rail-right" aria-label="CAM panel (collapsed)">
        <button className="ib" onClick={onToggle} aria-label="Expand CAM panel" title="Expand">
          <Icon name="left" width={2} />
        </button>
        <span className="rail-title">CAM</span>
      </aside>
    );
  }
  const send = (cmd: Command) => {
    const err = dispatch(cmd);
    if (err) onError(err);
    return !err;
  };
  const stock = doc.stock;
  const box = plan && typeof plan.stock !== 'string' ? plan.stock : null;
  const u = doc.units;
  const material = stock?.material;
  const accept = () => {
    if (!plan) return;
    const specs = plan.proposals.filter((p) => !skip[p.spec.key]).map((p) => {
      const op = ops[p.spec.key] ?? p.spec.op;
      if (op === p.spec.op) return p.spec;
      return { ...p.spec, op, toolId: op === 'pocket' ? material!.pocketTool : material!.profileTool, tabs: op === 'pocket' ? 0 : p.spec.tabs };
    });
    if (specs.length && send({ type: 'acceptToolpaths', toolpaths: specs })) {
      setOps({});
      setSkip({});
    }
  };
  const live = plan?.rows.filter((r) => r.toolpath?.enabled) ?? [];
  const canSave = live.length > 0 && live.every((r) => !r.error);

  const row = (r: PlannedRow, proposal: boolean) => {
    const key = r.spec.key;
    const tp = r.toolpath;
    const op = proposal ? ops[key] ?? r.spec.op : r.spec.op;
    const choices = r.feature ? OPS_FOR[r.feature.kind] : [r.spec.op];
    const isOpen = !proposal && expanded === tp?.id;
    return (
      <li key={key + (tp?.id ?? 'new')} className={'tp-row' + (picked === key ? ' picked' : '') + (r.error ? ' bad' : '') + (tp && !tp.enabled ? ' off' : '')}>
        <div className="tp-main" onClick={() => onPick(picked === key ? null : key)}>
          {proposal ? (
            <input type="checkbox" aria-label={`Accept ${r.spec.name}`} checked={!skip[key]} onClick={(e) => e.stopPropagation()} onChange={(e) => setSkip({ ...skip, [key]: !e.target.checked })} />
          ) : (
            <input
              type="checkbox"
              aria-label={`Cut ${r.spec.name}`}
              checked={tp!.enabled}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => send({ type: 'updateToolpath', id: tp!.id, patch: { enabled: e.target.checked } })}
            />
          )}
          <div className="tp-text">
            <div className="tp-name">
              {r.spec.name}
              {proposal && <span className="tag">New</span>}
            </div>
            <div className="tp-sub">
              {r.tool?.name ?? '—'} · {depthText(r, doc)}
              {!r.error && r.seconds > 0 && ` · ${formatTime(r.seconds)}`}
            </div>
            {r.error && <div className="tp-error">{r.error}</div>}
          </div>
          <select
            className="fld tp-op"
            aria-label={`Operation for ${r.spec.name}`}
            value={op}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              const v = e.target.value as OpKind;
              if (proposal) setOps({ ...ops, [key]: v });
              else send({ type: 'updateToolpath', id: tp!.id, patch: { op: v } });
            }}
          >
            {choices.map((o) => (
              <option key={o} value={o}>
                {OP_NAMES[o]}
              </option>
            ))}
          </select>
          {!proposal && (
            <button
              className="ib"
              aria-label={`Settings for ${r.spec.name}`}
              aria-expanded={isOpen}
              title="Settings"
              onClick={(e) => {
                e.stopPropagation();
                setExpanded(isOpen ? null : tp!.id);
              }}
            >
              <Icon name={isOpen ? 'left' : 'right'} width={2} />
            </button>
          )}
        </div>
        {isOpen && tp && <Settings doc={doc} row={r} tp={tp} send={send} />}
      </li>
    );
  };

  return (
    <aside className="panel panel-right" aria-label="CAM panel">
      <div className="cam-head">
        <span className="cam-title">{props.stockSetup ? 'Stock setup' : 'CAM'}</span>
        <button className="ib" onClick={onToggle} aria-label="Collapse CAM panel" title="Collapse">
          <Icon name="right" width={2} />
        </button>
      </div>
      {props.stockSetup ?? (
        <>
          <div className="sec-head">
            <span className="lbl">Stock</span>
          </div>
          <div className="card stock-card">
            {stock ? (
              <div className="stock-sum" data-testid="stock-summary">
                <div className="strong">
                  {box
                    ? `${formatLength(box.maxX - box.minX, u)} × ${formatLength(box.maxY - box.minY, u)} × ${formatLength(box.top - box.bottom, u)}`
                    : 'Needs attention'}
                </div>
                <div className="muted">{stock.material.name}</div>
                <div className="muted">
                  Z zero {stock.zZero} · X/Y {zeroName(stock.xyZero, u).toLowerCase()}
                </div>
                {plan && typeof plan.stock === 'string' && <div className="tp-error">{plan.stock}</div>}
              </div>
            ) : (
              <div className="strong">Not set</div>
            )}
            <button className="btn small" onClick={props.onSetUpStock}>
              {stock ? 'Edit' : 'Set up'}
            </button>
          </div>
          <div className="sec-head">
            <span className="lbl">Toolpaths</span>
          </div>
          <div className="cam-body">
            {!stock && <div className="empty">Set up stock first</div>}
            {stock && plan && plan.rows.length === 0 && plan.proposals.length === 0 && <div className="empty">Nothing to cut</div>}
            {plan && plan.rows.length > 0 && <ul className="tp-list">{plan.rows.map((r) => row(r, false))}</ul>}
            {plan && plan.proposals.length > 0 && (
              <>
                <ul className="tp-list proposals">{plan.proposals.map((r) => row(r, true))}</ul>
                <div className="tp-ok">
                  <button className="btn pri" onClick={accept} disabled={plan.proposals.every((p) => skip[p.spec.key])}>
                    OK
                  </button>
                </div>
              </>
            )}
            {plan && plan.uncut.length > 0 && (
              <ul className="tp-list">
                {plan.uncut.map((s) => (
                  <li key={s.id} className="tp-row off">
                    <div className="tp-main">
                      <div className="tp-text">
                        <div className="tp-name">{s.name}</div>
                        <div className="tp-sub">V-carve not available yet</div>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="cam-foot">
            <span className="grow muted" data-testid="cam-total">
              Total {formatTime(plan ? totalSeconds(plan) : 0)}
            </span>
            <button className={'btn' + (props.simulating ? ' on' : '')} disabled={!canSave && !props.simulating} aria-pressed={props.simulating} onClick={props.onSimulate}>
              {props.simulating ? 'Stop' : 'Simulate'}
            </button>
            <button className="btn pri" disabled={!canSave} onClick={props.onSave}>
              Save G-code
            </button>
          </div>
        </>
      )}
    </aside>
  );
}

function Settings({ doc, row, tp, send }: { doc: BilldDocument; row: PlannedRow; tp: Toolpath; send(cmd: Command): boolean }) {
  const u = doc.units;
  const m = doc.stock!.material;
  const cut = row.cut;
  const patch = (p: ToolpathPatch) => send({ type: 'updateToolpath', id: tp.id, patch: p });
  const isProfile = tp.op !== 'pocket';
  const mark = (k: keyof Toolpath) => (tp[k] !== undefined ? ' changed' : '');
  return (
    <div className="tp-settings form">
      <div className="form-row">
        <span className="form-label">Bit</span>
        <select className="fld grow" aria-label="Bit" value={tp.toolId} onChange={(e) => patch({ toolId: e.target.value })}>
          {m.tools.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>
      {cut && (
        <>
          <div className="form-row">
            <span className={'form-label' + mark('rpm')}>Spindle</span>
            <NumField label="Spindle speed" value={String(Math.round(cut.rpm))} read={(t) => Number(t) || null} onValue={(v) => patch({ rpm: v })} />
            <span className="muted">rpm</span>
          </div>
          <div className="form-row">
            <span className={'form-label' + mark('feed')}>Feed</span>
            <FeedField label="Feed rate" mmPerMin={cut.feed} units={u} onValue={(v) => patch({ feed: v })} />
            <span className="muted">{u === 'in' ? 'in/min' : 'mm/min'}</span>
          </div>
          <div className="form-row">
            <span className={'form-label' + mark('plunge')}>Plunge</span>
            <FeedField label="Plunge rate" mmPerMin={cut.plunge} units={u} onValue={(v) => patch({ plunge: v })} />
            <span className="muted">{u === 'in' ? 'in/min' : 'mm/min'}</span>
          </div>
          <div className="form-row">
            <span className={'form-label' + mark('stepdown')}>Pass depth</span>
            <LengthField label="Pass depth" mm={cut.stepdown} units={u} onValue={(v) => patch({ stepdown: v })} />
            {tp.op === 'pocket' && (
              <>
                <span className={'form-label' + mark('stepover')}>Stepover</span>
                <NumField label="Stepover" value={String(Math.round(cut.stepover * 100))} read={(t) => (Number(t.replace('%', '')) || NaN) / 100} onValue={(v) => patch({ stepover: v })} />
                <span className="muted">%</span>
              </>
            )}
          </div>
        </>
      )}
      <div className="form-row">
        <span className="form-label">Direction</span>
        <Seg
          label="Direction"
          value={tp.direction}
          options={[
            ['climb', 'Climb'],
            ['conventional', 'Conventional'],
          ]}
          onChange={(v) => patch({ direction: v })}
        />
      </div>
      {isProfile && row.feature?.through && (
        <div className="form-row">
          <span className="form-label">Tabs</span>
          <NumField label="Tabs" value={String(tp.tabs)} read={(t) => (/^\d+$/.test(t.trim()) ? Number(t) : null)} onValue={(v) => patch({ tabs: v })} />
          <span className="muted">
            {formatLength(m.tabWidth, u)} × {formatLength(m.tabHeight, u)}
          </span>
        </div>
      )}
      <div className="form-row">
        {(['rpm', 'feed', 'plunge', 'stepdown', 'stepover'] as const).some((k) => tp[k] !== undefined) && (
          <button className="btn small" onClick={() => patch({ rpm: undefined, feed: undefined, plunge: undefined, stepdown: undefined, stepover: undefined })}>
            Use material values
          </button>
        )}
        <span className="grow" />
        <button className="btn small" onClick={() => send({ type: 'deleteToolpath', id: tp.id })}>
          Delete
        </button>
      </div>
    </div>
  );
}
