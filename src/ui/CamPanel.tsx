// The permanent CAM side panel: stock summary, the toolpath list with smart CAM
// proposals waiting for OK, and Simulate / Save G-code.

import { useEffect, useState, type ReactNode } from 'react';
import type { Command } from '../core/commands';
import type { BoardBox } from '../cam/boards';
import type { BilldDocument, CutNumbers, OpKind, Toolpath } from '../core/model';
import { bitFor, clearingFor, validRampAngle, type ToolpathPatch } from '../core/camCommands';
import { OPS_FOR } from '../cam/recognize';
import { formatTime, needsStepover, totalSeconds, type CamPlan, type PlannedRow } from '../cam/plan';
import { ChipLoad, CutFields, NumField, OptField, OptLength, OptPercent, Seg, TextField } from './fields';
import { evalLength, type NameLookup } from '../core/expr';
import { formatLength, parseLength, parseNumber, type Units } from '../core/units';
import { toolGroups } from '../cam/materials';
import { Icon } from './icons';
import { KIND_NAMES } from './InlayPanel';
import { zeroName } from './StockPanel';

/** The operations, in the order menus list them. */
export const ALL_OPS: readonly OpKind[] = ['pocket', 'vcarve', 'profileInside', 'profileOutside'];

export const OP_NAMES: Record<OpKind, string> = {
  pocket: 'Pocket',
  vcarve: 'V-carve',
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
  /** Bits in the library. */
  bitCount: number;
  /** Open the bit library, to pick a toolpath's bit when given one. */
  onOpenBits(toolpath: string | null): void;
  /** Nesting, shown in place of the list while it is open. */
  nestSetup: ReactNode | null;
  /** Inlay settings, shown in place of the list while they are open. */
  inlaySetup: ReactNode | null;
  /** Open the settings of an inlay, or of a new one. */
  onInlay(id: string | null): void;
  onSetUpStock(): void;
  /** Every board with its stock worked out; empty in a job with just the one stock. */
  boards: readonly BoardBox[];
  /** Built parts lying on no board. */
  offBoards: number;
  onOpenBoard(id: string): void;
  onAddBoard(): void;
  /** Make every nested sheet a board of its own. */
  onSplitSheets(): void;
  /** Make a toolpath from the selected shapes, or start picking them. */
  onNewToolpath(op: OpKind): void;
  /** The toolpath (id) whose settings are open. */
  expanded: string | null;
  onExpand(id: string | null): void;
  /** The row picked in the list (feature key), drawn stronger on the canvas. */
  picked: string | null;
  onPick(key: string | null): void;
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
  simulating: boolean;
  onSimulate(): void;
  onSave(): void;
  /** Shapes a new toolpath starts with: what is selected in the sketch. */
  selectedShapes(op: OpKind): readonly string[];
  /** The hand-made toolpath whose shapes are being clicked in the 2D view. */
  shapePick: string | null;
  onShapePick(id: string | null): void;
  /** A toolpath's numbers were saved to its bit: keep them for later jobs. */
  onSavedToBit(toolId: string): void;
}

function depthText(row: PlannedRow, doc: BilldDocument): string {
  if (row.depth === null) return '—';
  return row.through ? `Through (${formatLength(row.depth, doc.units)})` : formatLength(row.depth, doc.units);
}

export function CamPanel(props: Props) {
  const { doc, plan, open, onToggle, picked, onPick, dispatch, onError, expanded, onExpand: setExpanded } = props;
  /** Proposals: the operation picked before OK, and which are left out. */
  const [ops, setOps] = useState<Record<string, OpKind>>({});
  const [skip, setSkip] = useState<Record<string, boolean>>({});
  /** Dragging rows to change the cutting order. */
  const [armed, setArmed] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [dropBelow, setDropBelow] = useState(false);
  const endDrag = () => {
    setDrag(null);
    setDropAt(null);
    setArmed(null);
  };
  /** Smart suggestions show only when asked for. */
  const [suggesting, setSuggesting] = useState(false);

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
      return { ...p.spec, op, toolId: bitFor(op, material!), tabs: op === 'pocket' ? 0 : p.spec.tabs };
    });
    if (specs.length && send({ type: 'acceptToolpaths', toolpaths: specs })) {
      setOps({});
      setSkip({});
      setSuggesting(false);
    }
  };
  const proposals = suggesting ? plan?.proposals ?? [] : [];
  /** Opening a suggestion's settings takes it into the list, so every setting can be edited. */
  const editProposal = (r: PlannedRow) => {
    const op = ops[r.spec.key] ?? r.spec.op;
    const spec = op === r.spec.op ? r.spec : { ...r.spec, op, toolId: bitFor(op, material!), tabs: op === 'pocket' ? 0 : r.spec.tabs };
    if (!send({ type: 'acceptToolpaths', toolpaths: [spec] })) return;
    const id = `T${doc.nextId}`;
    setExpanded(id);
    onPick(r.spec.key);
  };
  const live = plan?.rows.filter((r) => r.toolpath?.enabled) ?? [];
  const canSave = live.length > 0 && live.every((r) => !r.error);

  const row = (r: PlannedRow, proposal: boolean, index = 0) => {
    const key = r.spec.key;
    // The plan follows the document a moment behind; the boxes show what is in the document now.
    const tp = r.toolpath && (doc.toolpaths.find((t) => t.id === r.toolpath!.id) ?? r.toolpath);
    const op = proposal ? ops[key] ?? r.spec.op : tp!.op;
    const choices = r.spec.shapes ? ALL_OPS : r.feature ? OPS_FOR[r.feature.kind] : [r.spec.op];
    const isOpen = !proposal && expanded === tp?.id;
    return (
      <li
        key={key + (tp?.id ?? 'new')}
        className={
          'tp-row' +
          (picked === key ? ' picked' : '') +
          (r.error ? ' bad' : '') +
          (tp && !tp.enabled ? ' off' : '') +
          (drag && dropAt === index && drag !== tp?.id ? (dropBelow ? ' drop-after' : ' drop-before') : '')
        }
        data-testid={proposal ? undefined : `toolpath-${index}`}
        // Dragging starts only from the handle, so text boxes keep working.
        draggable={!proposal && armed === tp?.id}
        onDragStart={(e) => {
          e.dataTransfer.setData('text/plain', tp!.id);
          e.dataTransfer.effectAllowed = 'move';
          setDrag(tp!.id);
        }}
        onDragOver={(e) => {
          if (!drag || proposal) return;
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          setDropAt(index);
          setDropBelow(e.clientY > box.top + box.height / 2);
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (!drag || proposal) return;
          const from = doc.toolpaths.findIndex((t) => t.id === drag);
          let to = index + (dropBelow ? 1 : 0);
          if (from < to) to--;
          send({ type: 'moveToolpath', id: drag, to });
          endDrag();
        }}
        onDragEnd={endDrag}
      >
        <div className="tp-main" onClick={() => onPick(picked === key ? null : key)}>
          {!proposal && (
            <span
              className="drag-handle"
              title="Drag to change the cutting order"
              aria-label={`Drag ${r.spec.name}`}
              onMouseDown={() => setArmed(tp!.id)}
              onMouseUp={() => setArmed(null)}
              onClick={(e) => e.stopPropagation()}
            >
              ⠿
            </span>
          )}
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
              {r.tool?.name ?? material?.tools.find((t) => t.id === r.spec.toolId)?.name ?? '—'} · {depthText(r, doc)}
              {r.elsewhere && ' · Not on this sheet'}
              {r.nothing && ' · Nothing to clear'}
              {!r.error && r.seconds > 0 && ` · ${formatTime(r.seconds)}`}
            </div>
            {r.error && <div className="tp-error">{r.error}</div>}
          </div>
          {tp?.clears ? (
            <span className="muted">Clearing</span>
          ) : tp?.inlay ? (
            <span className="muted">Inlay</span>
          ) : (
            <select
              className="fld tp-op"
              aria-label={`Operation for ${r.spec.name}`}
              value={op}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                const v = e.target.value as OpKind;
                if (proposal) setOps({ ...ops, [key]: v });
                else send({ type: 'updateToolpath', id: tp!.id, patch: { op: v, ...((v === 'vcarve') !== (op === 'vcarve') ? { toolId: bitFor(v, material!) } : {}) } });
              }}
            >
              {choices.map((o) => (
                <option key={o} value={o}>
                  {OP_NAMES[o]}
                </option>
              ))}
            </select>
          )}
          <button
            className="ib"
            aria-label={`Settings for ${r.spec.name}`}
            aria-expanded={isOpen}
            title="Settings"
            onClick={(e) => {
              e.stopPropagation();
              if (proposal) return editProposal(r);
              setExpanded(isOpen ? null : tp!.id);
              if (!isOpen) onPick(key);
              if (isOpen && props.shapePick === tp!.id) props.onShapePick(null);
            }}
          >
            <Icon name={isOpen ? 'left' : 'right'} width={2} />
          </button>
        </div>
        {/* The plan is a frame behind the job, so after New or Open the stock may already be gone. */}
        {isOpen && tp && doc.stock && (
          <Settings
            doc={doc}
            row={r}
            tp={tp}
            send={send}
            picking={props.shapePick === tp.id}
            onPicking={(on) => props.onShapePick(on ? tp.id : null)}
            onSavedToBit={() => props.onSavedToBit(tp.toolId)}
            onOpenBits={() => props.onOpenBits(tp.id)}
            stockTop={box?.top ?? 0}
            values={plan!.values}
            onError={onError}
            onInlay={props.onInlay}
          />
        )}
      </li>
    );
  };

  return (
    <aside className="panel panel-right" aria-label="CAM panel">
      <div className="cam-head">
        <span className="cam-title">{props.stockSetup ? 'Stock setup' : props.nestSetup ? 'Nest' : props.inlaySetup ? 'Inlay' : 'CAM'}</span>
        <button className="ib" onClick={onToggle} aria-label="Collapse CAM panel" title="Collapse">
          <Icon name="right" width={2} />
        </button>
      </div>
      {props.stockSetup ?? props.nestSetup ?? props.inlaySetup ?? (
        <>
          <div className="sec-head">
            <span className="lbl">Stock</span>
            {stock && (
              <button className="btn small" onClick={props.onAddBoard}>
                Add stock
              </button>
            )}
          </div>
          {props.boards.length > 0 && (
            <ul className="tp-list" aria-label="Stock list">
              {props.boards.map(({ board, setup, stock: s }) => {
                const on = board.setup === null;
                const sheets = setup.sheets?.count ?? 1;
                return (
                  <li key={board.id} className={'tp-row board-row' + (on ? ' picked' : '') + (typeof s === 'string' ? ' bad' : '')}>
                    <button className="board-open" aria-pressed={on} onClick={() => props.onOpenBoard(board.id)}>
                      <span className="tp-name">{board.name}</span>
                      <span className="tp-sub">
                        {typeof s === 'string' ? s : [s.maxX - s.minX, s.maxY - s.minY, s.top - s.bottom].map((v) => formatLength(v, u)).join(' × ')}
                        {sheets > 1 && ` · ${sheets} sheets`}
                      </span>
                      <span className="tp-sub">{setup.stock.material.name}</span>
                    </button>
                    {on && (
                      <button className="btn small" onClick={props.onSetUpStock}>
                        Edit
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {props.offBoards > 0 && <div className="tp-error board-note">{props.offBoards === 1 ? '1 part isn’t on any stock' : `${props.offBoards} parts aren’t on any stock`}</div>}
          {props.boards.length === 0 && (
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
          )}
          {doc.sheets && doc.sheets.count > 1 && (
            <div className="sheet-pick" role="group" aria-label="Sheet">
              <button className="ib" aria-label="Previous sheet" title="Previous sheet" disabled={doc.sheets.active === 0} onClick={() => send({ type: 'setActiveSheet', index: doc.sheets!.active - 1 })}>
                <Icon name="left" width={2} />
              </button>
              <span className="strong">
                Sheet {doc.sheets.active + 1} of {doc.sheets.count}
              </span>
              <button className="ib" aria-label="Next sheet" title="Next sheet" disabled={doc.sheets.active === doc.sheets.count - 1} onClick={() => send({ type: 'setActiveSheet', index: doc.sheets!.active + 1 })}>
                <Icon name="right" width={2} />
              </button>
              <span className="grow" />
              {stock && (
                <button className="btn small" title="Make each sheet its own stock" onClick={props.onSplitSheets}>
                  Split
                </button>
              )}
            </div>
          )}
          <div className="sec-head">
            <span className="lbl">Bits</span>
          </div>
          <div className="card stock-card">
            <div className="stock-sum">
              <div className="strong">{props.bitCount === 1 ? '1 bit' : `${props.bitCount} bits`}</div>
            </div>
            <button className="btn small" aria-label="Bit library" onClick={() => props.onOpenBits(null)}>
              Library
            </button>
          </div>
          {doc.inlays && (
            <>
              <div className="sec-head">
                <span className="lbl">Inlays</span>
              </div>
              <ul className="tp-list" aria-label="Inlays">
                {doc.inlays.map((n) => (
                  <li key={n.id} className="tp-row board-row">
                    <div className="board-open">
                      <span className="tp-name">{n.name}</span>
                      <span className="tp-sub">
                        {KIND_NAMES[n.kind]} · {formatLength(n.pocketDepth, u)} deep
                      </span>
                    </div>
                    <button className="btn small" aria-label={`Edit ${n.name}`} onClick={() => props.onInlay(n.id)}>
                      Edit
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="sec-head">
            <span className="lbl">Toolpaths</span>
            <span className="grow" />
            {stock && (
              <>
                <select
                  className="fld small"
                  aria-label="New toolpath"
                  value=""
                  onChange={(e) => {
                    if (e.target.value === 'inlay') props.onInlay(null);
                    else if (e.target.value) props.onNewToolpath(e.target.value as OpKind);
                  }}
                >
                  <option value="">New toolpath…</option>
                  {ALL_OPS.map((o) => (
                    <option key={o} value={o}>
                      {OP_NAMES[o]}
                    </option>
                  ))}
                  <option value="inlay">Inlay</option>
                </select>
                <button className={'btn small' + (suggesting ? ' on' : '')} aria-pressed={suggesting} onClick={() => setSuggesting(!suggesting)}>
                  Suggest
                </button>
              </>
            )}
          </div>
          <div className="cam-body">
            {!stock && <div className="empty">Set up stock first</div>}
            {stock && plan && plan.rows.length === 0 && proposals.length === 0 && <div className="empty">{suggesting ? 'Nothing to suggest' : 'No toolpaths'}</div>}
            {plan && plan.rows.length > 0 && <ul className="tp-list">{plan.rows.map((r, i) => row(r, false, i))}</ul>}
            {proposals.length > 0 && (
              <>
                <ul className="tp-list proposals">{proposals.map((r) => row(r, true))}</ul>
                <div className="tp-ok">
                  <button className="btn" onClick={() => setSuggesting(false)}>
                    Cancel
                  </button>
                  <button className="btn pri" onClick={accept} disabled={proposals.every((p) => skip[p.spec.key])}>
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
                        <div className="tp-sub">Not cut</div>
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

const CUT_KEYS = ['rpm', 'feed', 'plunge', 'stepdown', 'stepover'] as const;
const CUT_NAMES = { rpm: 'spindle', feed: 'feed', plunge: 'plunge', stepdown: 'pass depth', stepover: 'stepover' } as const;
/** A toolpath's own numbers, leaving out the ones it doesn't set. */
function defined(tp: Toolpath): Partial<Record<(typeof CUT_KEYS)[number], number>> {
  const out: Partial<Record<(typeof CUT_KEYS)[number], number>> = {};
  for (const k of CUT_KEYS) if (tp[k] !== undefined) out[k] = tp[k];
  return out;
}

/**
 * A depth box that takes a length or an equation (Pocket1.depth + 0.05).
 * Shows the equation when there is one, else the value used.
 */
function DepthField(props: {
  label: string;
  units: Units;
  value: number | undefined;
  expr: string | undefined;
  /** What is used when nothing is set (from the feature), mm. */
  fallback: number | undefined;
  zero?: boolean;
  /** Shown in the empty box. */
  placeholder?: string;
  check(expr: string): number | string;
  onSet(v: { value?: number; expr?: string }): void;
  onError(m: string): void;
}) {
  const u = props.units;
  const shown = props.expr ?? (props.value !== undefined ? formatLength(props.value, u, false) : props.fallback !== undefined ? formatLength(props.fallback, u, false) : '');
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const t = text.trim();
    if (t === shown) return;
    if (!t) return props.onSet({});
    const n = parseLength(t, u);
    if (n !== null) {
      if (n < 0 || (n === 0 && !props.zero)) return (setText(shown), props.onError(`${props.label} must be more than zero`));
      return props.onSet({ value: n });
    }
    const v = props.check(t);
    if (typeof v === 'string') return (setText(shown), props.onError(`${props.label}: ${v}`));
    props.onSet({ expr: t });
  };
  return (
    <input
      className={'fld grow' + (props.expr ? ' expr' : '')}
      aria-label={props.label}
      placeholder={props.placeholder}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setText(shown);
      }}
    />
  );
}

function Settings(props: {
  doc: BilldDocument;
  row: PlannedRow;
  tp: Toolpath;
  send(cmd: Command): boolean;
  picking: boolean;
  onPicking(on: boolean): void;
  onSavedToBit(): void;
  onOpenBits(): void;
  /** Model height of the stock top, mm. */
  stockTop: number;
  values: NameLookup;
  onError(m: string): void;
  onInlay(id: string): void;
}) {
  const { doc, row, tp, send } = props;
  const u = doc.units;
  const m = doc.stock!.material;
  const tool = m.tools.find((t) => t.id === tp.toolId);
  const mine: CutNumbers = m.cuts.find((c) => c.toolId === tp.toolId) ?? {};
  const base: CutNumbers = { ...tool?.start, ...mine };
  /** Numbers that still come from the bit's starting values, not from the user. */
  const needed = CUT_KEYS.filter((k) => k !== 'stepover' || needsStepover(tp));
  const starting = needed.filter((k) => tp[k] === undefined && mine[k] === undefined && tool?.start?.[k] !== undefined);
  const patch = (p: ToolpathPatch) => send({ type: 'updateToolpath', id: tp.id, patch: p });
  const isCarve = tp.op === 'vcarve';
  /** Its shapes and depths come from the V-carve it clears. */
  const isClearing = tp.clears !== undefined;
  const clearing = isCarve ? clearingFor(doc.toolpaths, tp.id) : undefined;
  const isProfile = tp.op !== 'pocket' && !isCarve;
  const f = row.feature;
  const own = CUT_KEYS.some((k) => tp[k] !== undefined);
  const bf = tp.bottomFinish;
  const sf = tp.sideFinish;
  const [advOpen, setAdvOpen] = useState(false);
  const advanced = advOpen || !!bf || !!sf;
  const cut = { ...base, ...defined(tp) };
  // New text is read in the job's units; a stored equation in the units it was typed in.
  const check = (e: string) => evalLength(e, u, props.values);
  return (
    <div className="tp-settings form">
      <div className="form-row">
        <span className="form-label">Name</span>
        <TextField label="Toolpath name" value={tp.name} onValue={(v) => patch({ name: v })} />
      </div>
      {tp.shapes && (
        <div className="form-row">
          <span className="form-label">Shapes</span>
          <span className="grow">{tp.shapes.length === 0 ? 'None picked' : tp.shapes.length === 1 ? '1 shape' : `${tp.shapes.length} shapes`}</span>
          <button className={'btn small face-pick' + (props.picking ? ' on' : '')} aria-pressed={props.picking} onClick={() => props.onPicking(!props.picking)}>
            Pick shapes
          </button>
        </div>
      )}
      {!isClearing && !tp.inlay && (
        <>
          <div className="form-row">
            <span className={'form-label' + (tp.startDepth !== undefined || tp.startDepthExpr ? ' changed' : '')}>Start depth</span>
            <DepthField
              label="Start depth"
              units={u}
              zero
              value={tp.startDepth}
              expr={tp.startDepthExpr}
              fallback={f ? Math.max(0, props.stockTop - f.top) : 0}
              check={check}
              onError={props.onError}
              onSet={(v) => patch({ startDepth: v.value, startDepthExpr: v.expr, startDepthUnits: v.expr ? u : undefined })}
            />
          </div>
          <div className="form-row">
            <span className={'form-label' + (tp.cutDepth !== undefined || tp.cutDepthExpr ? ' changed' : '')}>{isCarve ? 'Flat depth' : 'Cut depth'}</span>
            <DepthField
              label={isCarve ? 'Flat depth' : 'Cut depth'}
              placeholder={isCarve ? 'Full' : undefined}
              units={u}
              value={tp.cutDepth}
              expr={tp.cutDepthExpr}
              fallback={f ? f.top - f.bottom : undefined}
              check={check}
              onError={props.onError}
              onSet={(v) => patch({ cutDepth: v.value, cutDepthExpr: v.expr, cutDepthUnits: v.expr ? u : undefined })}
            />
          </div>
        </>
      )}
      <div className="form-row one">
        <span className="form-label">Bit</span>
        <select className="fld grow" aria-label="Bit" value={tp.toolId} onChange={(e) => patch({ toolId: e.target.value })}>
          {toolGroups(m.tools).map((g) => (
            <optgroup key={g.type} label={g.label}>
              {g.tools.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} (⌀ {formatLength(t.diameter, u)})
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <button className="btn small" aria-label="Pick bit from library" onClick={props.onOpenBits}>
          Library
        </button>
      </div>
      {starting.length > 0 && <div className="starting">Starting values{starting.length < needed.length && `: ${starting.map((k) => CUT_NAMES[k]).join(', ')}`}</div>}
      <CutFields
        units={u}
        value={cut}
        changed={(k) => tp[k] !== undefined}
        flutes={tool?.flutes ?? 2}
        pocket={needsStepover(tp)}
        noChip
        onChange={(k, v) => patch({ [k]: v === undefined || v === base[k] ? undefined : v })}
      />
      {(!isCarve || needsStepover(tp)) && (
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
      )}
      {isCarve && (needsStepover(tp) || clearing) && (
        <label className="form-row check">
          <input type="checkbox" checked={!!clearing} onChange={(e) => send({ type: 'setClearing', id: tp.id, toolId: e.target.checked ? m.pocketTool : null })} />
          <span>Clear with end mill</span>
        </label>
      )}
      {clearing && (
        <div className="form-row one sub">
          <span className="form-label">Bit</span>
          <select className="fld grow" aria-label="Clearing bit" value={clearing.toolId} onChange={(e) => send({ type: 'setClearing', id: tp.id, toolId: e.target.value })}>
            {toolGroups(m.tools.filter((t) => t.type === 'flat' || t.id === clearing.toolId)).flatMap((g) => g.tools).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} (⌀ {formatLength(t.diameter, u)})
              </option>
            ))}
          </select>
        </div>
      )}
      {!isCarve && (
        <label className="form-row check">
          <input type="checkbox" checked={!tp.plungeStraight} onChange={(e) => patch({ plungeStraight: e.target.checked ? undefined : true })} />
          <span>Ramp in</span>
        </label>
      )}
      {!isCarve && !tp.plungeStraight && (
        <div className="form-row sub">
          <span className="form-label">Angle</span>
          <OptField
            label="Ramp angle"
            value={tp.rampAngle === undefined ? '' : String(tp.rampAngle)}
            placeholder="Auto"
            read={(t) => {
              const v = parseNumber(t.replace('°', ''));
              return v !== null && validRampAngle(v) ? v : null;
            }}
            onValue={(v) => patch({ rampAngle: v })}
          />
          <span className="muted">° max</span>
        </div>
      )}
      {!isCarve && !isClearing && !tp.inlay && (
        <>
          <div className="form-row">
            <span className="form-label">Leave on sides</span>
            <OptField
              label="Material to leave on sides"
              value={tp.leaveSides === undefined ? '' : formatLength(tp.leaveSides, u, false)}
              placeholder="0"
              read={(t) => parseLength(t, u)}
              onValue={(v) => patch({ leaveSides: v === 0 ? undefined : v })}
            />
          </div>
          <div className="form-row">
            <span className="form-label">Leave on bottom</span>
            <OptField
              label="Material to leave on bottom"
              value={tp.leaveBottom === undefined ? '' : formatLength(tp.leaveBottom, u, false)}
              placeholder="0"
              read={(t) => parseLength(t, u)}
              onValue={(v) => patch({ leaveBottom: v === 0 ? undefined : v })}
            />
          </div>
        </>
      )}
      {isProfile && (
        <>
          <label className="form-row check">
            <input type="checkbox" checked={tp.tabs > 0} onChange={(e) => patch({ tabs: e.target.checked ? 4 : 0 })} />
            <span>Tabs</span>
            {tp.tabs > 0 && !row.through && <span className="muted">only on through cuts</span>}
          </label>
          {tp.tabs > 0 && (
            <div className="form-row sub">
              <span className="form-label">Number</span>
              <NumField label="Number of tabs" value={String(tp.tabs)} read={(t) => (/^\d+$/.test(t.trim()) && Number(t) >= 1 ? Number(t) : null)} onValue={(v) => patch({ tabs: v })} />
              <span className="muted">
                {formatLength(m.tabWidth, u)} × {formatLength(m.tabHeight, u)}
              </span>
            </div>
          )}
        </>
      )}
      <label className="form-row check">
        <input
          type="checkbox"
          checked={advanced}
          onChange={(e) => {
            setAdvOpen(e.target.checked);
            // Turning Advanced off turns its features off.
            if (!e.target.checked && (bf || sf)) patch({ bottomFinish: undefined, sideFinish: undefined });
          }}
        />
        <span>Advanced</span>
      </label>
      {advanced && (
        <div className="adv">
          <ChipLoad units={u} rpm={cut.rpm} feed={cut.feed} flutes={tool?.flutes ?? 2} onFeed={(x) => patch({ feed: x })} />
          {tp.op === 'pocket' && !isClearing && (
            <>
              <label className="form-row check">
                <input type="checkbox" checked={!!bf} onChange={(e) => patch({ bottomFinish: e.target.checked ? { passes: 1, leave: 0 } : undefined })} />
                <span>Bottom finish</span>
              </label>
              {bf && (
                <>
                  <div className="form-row sub">
                    <span className="form-label">Passes</span>
                    <NumField label="Bottom finish passes" value={String(bf.passes)} read={passesOf} onValue={(v) => patch({ bottomFinish: { ...bf, passes: v } })} />
                  </div>
                  <div className="form-row sub">
                    <span className="form-label">Depth</span>
                    <OptLength label="Bottom finish depth" mm={bf.leave} units={u} zero onValue={(v) => patch({ bottomFinish: { ...bf, leave: v ?? 0 } })} />
                    <span className="muted">{u === 'in' ? 'in' : 'mm'} left for it</span>
                  </div>
                  <div className="form-row sub">
                    <span className="form-label">Stepover</span>
                    <OptPercent label="Bottom finish stepover" value={bf.stepover} onValue={(v) => patch({ bottomFinish: { ...bf, stepover: v } })} />
                    <span className="muted">% of diameter</span>
                  </div>
                </>
              )}
            </>
          )}
          {!isCarve && !isClearing && (
            <>
              <label className="form-row check">
                <input type="checkbox" checked={!!sf} onChange={(e) => patch({ sideFinish: e.target.checked ? { passes: 1, reverse: false } : undefined })} />
                <span>Side finish</span>
              </label>
              {sf && (
                <>
                  <div className="form-row sub">
                    <span className="form-label">Passes</span>
                    <NumField label="Side finish passes" value={String(sf.passes)} read={passesOf} onValue={(v) => patch({ sideFinish: { ...sf, passes: v } })} />
                  </div>
                  <div className="form-row sub">
                    <span className="form-label">Depth</span>
                    <OptLength label="Side finish depth" mm={sf.depth ?? cut.stepdown} units={u} onValue={(v) => patch({ sideFinish: { ...sf, depth: v === cut.stepdown ? undefined : v } })} />
                    <span className="muted">{u === 'in' ? 'in' : 'mm'} per pass down</span>
                  </div>
                  <div className="form-row sub">
                    <span className="form-label">Stepover</span>
                    <OptLength label="Side finish stepover" mm={sf.step} units={u} onValue={(v) => patch({ sideFinish: { ...sf, step: v } })} />
                    <span className="muted">{u === 'in' ? 'in' : 'mm'} per pass</span>
                  </div>
                  <label className="form-row check sub">
                    <input type="checkbox" checked={sf.reverse} onChange={(e) => patch({ sideFinish: { ...sf, reverse: e.target.checked } })} />
                    <span>Reverse</span>
                  </label>
                </>
              )}
            </>
          )}
        </div>
      )}
      <div className="form-row">
        {own && (
          <>
            <button
              className="btn small"
              title="Make these numbers the bit's numbers for this material"
              onClick={() => send({ type: 'saveToBit', id: tp.id }) && props.onSavedToBit()}
            >
              Save to bit
            </button>
            <button className="btn small" onClick={() => patch({ rpm: undefined, feed: undefined, plunge: undefined, stepdown: undefined, stepover: undefined })}>
              Use bit values
            </button>
          </>
        )}
        <span className="grow" />
        {tp.inlay ? (
          <button className="btn small" onClick={() => props.onInlay(tp.inlay!)}>
            Edit inlay
          </button>
        ) : (
          <button className="btn small" onClick={() => send({ type: 'deleteToolpath', id: tp.id })}>
            Delete
          </button>
        )}
      </div>
    </div>
  );
}

const passesOf = (t: string) => (/^\d+$/.test(t.trim()) && Number(t) >= 1 && Number(t) <= 10 ? Number(t) : null);
