// The permanent CAM side panel: stock summary, the toolpath list with smart CAM
// proposals waiting for OK, and Simulate / Save G-code.

import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Command } from '../core/commands';
import type { BoardBox } from '../cam/boards';
import type { BilldDocument, CutNumbers, OpKind, Side, Toolpath } from '../core/model';
import { CUT_KEYS, bitFor, clearingFor, restBit, restFor, takesRest, validRampAngle, type ToolpathPatch } from '../core/camCommands';
import { OPS_FOR } from '../cam/recognize';
import { formatTime, needsStepover, totalSeconds, type CamPlan, type PlannedRow } from '../cam/plan';
import { BoxNamesContext, above, CutFields, NumField, OptField, OptLength, OptPercent, Seg, TextField, whole, type Accept } from './fields';
import { evalLength, type NameLookup } from '../core/expr';
import { formatLength, type Units } from '../core/units';
import { toolGroups } from '../cam/materials';
import { MACHINES, type PostDefinition } from '../cam/post';
import type { PlannerState } from '../cam/background/planner';
import { CarveSettings } from './CarveSettings';
import { Icon } from './icons';
import { SectionsContext, startToolpath } from './sections';
import { KIND_NAMES } from './InlayPanel';
import { sideZeroName, zeroName } from './StockPanel';
import { SIDES } from '../cam/turn';
import type { TileLayout } from '../cam/tiles';
import { tileLines } from './TilingForm';

/** The operations, in the order menus list them. */
export const ALL_OPS: readonly OpKind[] = ['pocket', 'vcarve', 'profileInside', 'profileOutside'];

/** Toolpaths that carve a 3D model. */
export const CARVE_OPS: readonly OpKind[] = ['relief3dRough', 'relief3dFinish'];

export const OP_NAMES: Record<OpKind, string> = {
  pocket: 'Pocket',
  vcarve: 'V-carve',
  profileOutside: 'Profile outside',
  profileInside: 'Profile inside',
  relief3dRough: '3D rough',
  relief3dFinish: '3D finish',
};

interface Props {
  doc: BilldDocument;
  plan: CamPlan | null;
  open: boolean;
  /** Another panel is in its place; keep what is open in this one. */
  hidden: boolean;
  onToggle(): void;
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
  /** Set up a side of a part; null while nothing is built. */
  onAddSide: (() => void) | null;
  /** Make every nested sheet a board of its own. */
  onSplitSheets(): void;
  /** Make a toolpath from the selected shapes, or start picking them. */
  onNewToolpath(op: OpKind): void;
  /** The toolpath (id) whose settings are open. */
  expanded: string | null;
  onExpand(id: string | null): void;
  /** Close the open toolpath's settings: keep the changes, or put it back as it was when they opened. */
  onEndEdit?(keep: boolean): void;
  /** The row picked in the list (feature key), drawn stronger on the canvas. */
  picked: string | null;
  onPick(key: string | null): void;
  /** Rows picked with Ctrl or Shift as well. */
  morePicked?: readonly string[];
  onPickMore?(key: string): void;
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
  /** How a job longer than the machine is split, or why it can't be. */
  tiles: TileLayout | string | null;
  simulating: boolean;
  onSimulate(): void;
  onSave(): void;
  machine: PostDefinition;
  onMachine(m: PostDefinition): void;
  /** The face whose toolpaths are listed, in a two-sided job. */
  side: Side;
  onSide(side: Side): void;
  /** The hand-made toolpath whose shapes are being clicked in the 2D view. */
  shapePick: string | null;
  /** A new toolpath waiting for its first shape: it isn't made until one is clicked. */
  pendingOp?: OpKind | null;
  suggesting?: boolean;
  onSuggesting?(on: boolean): void;
  /** The toolpath whose cut depth is being picked from a face of the model. */
  depthPick?: string | null;
  onDepthPick?(id: string | null): void;
  /** The toolpath whose tab spots are being clicked in the drawing. */
  tabPick?: string | null;
  onTabPick?(id: string | null): void;
  onShapePick(id: string | null): void;
  /** A toolpath's numbers were saved to its bit: keep them for later jobs. */
  onSavedToBit(toolId: string): void;
  /** Whether toolpaths are being calculated, and how far that is. */
  planning: PlannerState;
  onStopPlanning(): void;
  /** Calculate after all. */
  onPlan(): void;
  /** What the simulation found wrong. */
  simProblems: readonly string[];
  /** The simulation is being worked out. */
  simBusy: boolean;
}

function depthText(row: PlannedRow, doc: BilldDocument): string {
  if (row.depth === null) return '—';
  const below = row.into ? ` · ${formatLength(row.into, doc.units)} below the stock` : '';
  return row.through ? `Through (${formatLength(row.depth, doc.units)})${below}` : formatLength(row.depth, doc.units);
}

export const SIDE_NAMES: Record<Side, string> = { top: 'Top', bottom: 'Bottom' };

/** Most calculations are over before anyone could read about them, ms. */
const QUIET = 400;

function Calculating({ state, carving, onStop, onGo }: { state: PlannerState; carving: boolean; onStop(): void; onGo(): void }) {
  const busy = state.status === 'busy' || (state.status === 'ready' && carving);
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!busy) return setLong(false);
    const t = setTimeout(() => setLong(true), QUIET);
    return () => clearTimeout(t);
  }, [busy]);
  if (state.status === 'stopped')
    return (
      <div className="calc-row" role="status">
        <span className={'grow' + (state.error ? ' tp-error' : '')}>{state.error ?? 'Toolpaths not calculated'}</span>
        <button className="btn small" onClick={onGo}>
          Calculate
        </button>
      </div>
    );
  if (!busy || !long) return null;
  const done = state.status === 'busy' ? (state.of > 0 ? Math.max(0, state.at - 1) / state.of : 0) : state.carving;
  return (
    <div className="calc-row" role="status">
      <span className="grow">
        {state.status === 'ready' ? `Calculating 3D toolpath ${Math.floor(state.carving * 100)}%` : state.at > 0 ? `Calculating toolpaths ${state.at} of ${state.of}` : 'Calculating toolpaths'}
        <progress max={1} value={done} aria-label="Calculating" />
      </span>
      <button className="btn small" onClick={onStop} aria-label="Cancel calculating">
        Cancel
      </button>
    </div>
  );
}

export function CamPanel(props: Props) {
  const { doc, plan, open, onToggle, picked, onPick, dispatch, onError, expanded, onExpand: setExpanded } = props;
  const sections = useContext(SectionsContext);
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
  /** Smart suggestions show only when asked for; the drawing shows their lines only then too. */
  const [ownSuggesting, setOwnSuggesting] = useState(false);
  const suggesting = props.suggesting ?? ownSuggesting;
  const setSuggesting = props.onSuggesting ?? setOwnSuggesting;

  if (props.hidden) return null;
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
  const two = plan?.two ?? null;
  const shown = plan ? plan.rows.filter((r) => !two || r.side === props.side) : [];
  const u = doc.units;
  const material = stock?.material;
  /** How a two-sided board is turned over and lined up, or a long one slid along. */
  const turning = stock?.twoSided
    ? [
        `${SIDE_NAMES[stock.twoSided.first]} first · turn ${stock.twoSided.turn === 'leftRight' ? 'left to right' : 'front to back'}`,
        ...(two?.pinLength != null ? [`Pins up to ${formatLength(two.pinLength, u)} long`] : []),
      ]
    : props.tiles && typeof props.tiles !== 'string'
      ? tileLines(props.tiles, u)
      : [];
  const accept = () => {
    if (!plan) return;
    const specs = plan.proposals.filter((p) => !skip[p.spec.key]).map((p) => {
      const op = ops[p.spec.key] ?? p.spec.op;
      return startToolpath(op === p.spec.op ? p.spec : { ...p.spec, op, toolId: bitFor(op, material!), tabs: op === 'pocket' ? 0 : p.spec.tabs }, sections);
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
    const spec = startToolpath(op === r.spec.op ? r.spec : { ...r.spec, op, toolId: bitFor(op, material!), tabs: op === 'pocket' ? 0 : r.spec.tabs }, sections);
    if (!send({ type: 'acceptToolpaths', toolpaths: [spec] })) return;
    const id = `T${doc.nextId}`;
    setExpanded(id);
    onPick(r.spec.key);
  };
  const live = plan?.rows.filter((r) => r.toolpath?.enabled) ?? [];
  const canSave = live.length > 0 && live.every((r) => !r.error) && typeof props.tiles !== 'string';

  /** 3D toolpaths are worked out one after another: the first one waiting is the one under way. */
  const underWay = plan?.rows.find((r) => r.pending);

  const allOps = ALL_OPS.filter((o) => o !== 'vcarve' || sections.has('vcarve'));

  const row = (r: PlannedRow, proposal: boolean, index = 0) => {
    const key = r.spec.key;
    // The plan follows the document a moment behind; the boxes show what is in the document now.
    const tp = r.toolpath && (doc.toolpaths.find((t) => t.id === r.toolpath!.id) ?? r.toolpath);
    const op = proposal ? ops[key] ?? r.spec.op : tp!.op;
    const choices = r.spec.carve ? [r.spec.op] : r.spec.shapes ? allOps : r.feature ? OPS_FOR[r.feature.kind] : [r.spec.op];
    const isOpen = !proposal && expanded === tp?.id;
    return (
      <li
        key={key + (tp?.id ?? 'new')}
        className={
          'tp-row' +
          (picked === key || props.morePicked?.includes(key) ? ' picked' : '') +
          (r.error && !r.pending ? ' bad' : '') +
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
          // The list may show one face only; the cutting order runs over both.
          let to = doc.toolpaths.findIndex((t) => t.id === tp!.id) + (dropBelow ? 1 : 0);
          if (from < to) to--;
          send({ type: 'moveToolpath', id: drag, to });
          endDrag();
        }}
        onDragEnd={endDrag}
      >
        <div
          className="tp-main"
          onClick={(e) => {
            if ((e.ctrlKey || e.metaKey || e.shiftKey) && !proposal && props.onPickMore) props.onPickMore(key);
            else onPick(picked === key && !props.morePicked?.length ? null : key);
          }}
        >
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
              {proposal && two && `${SIDE_NAMES[r.side]} · `}
              {r.tool?.name ?? material?.tools.find((t) => t.id === r.spec.toolId)?.name ?? '—'} · {depthText(r, doc)}
              {r.elsewhere && ' · Not on this sheet'}
              {r.nothing && (r.spec.rest ? ' · Nothing left to cut' : ' · Nothing to clear')}
              {!r.error && r.seconds > 0 && ` · ${formatTime(r.seconds)}`}
            </div>
            {r.pending ? <div className="tp-sub">{r === underWay ? `Calculating ${Math.floor(props.planning.carving * 100)}%` : 'Waiting'}</div> : (r.error ?? r.warning) && <div className="tp-error">{r.error ?? r.warning}</div>}
          </div>
          {tp?.clears ? (
            <span className="muted">Clearing</span>
          ) : tp?.rest ? (
            <span className="muted">Rest</span>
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
            pickingDepth={props.depthPick === tp.id}
            onPickDepth={(on) => props.onDepthPick?.(on ? tp.id : null)}
            pickingTabs={props.tabPick === tp.id}
            onPickTabs={(on) => props.onTabPick?.(on ? tp.id : null)}
            onSavedToBit={() => props.onSavedToBit(tp.toolId)}
            onOpenBits={() => props.onOpenBits(tp.id)}
            stockTop={(two ? two.boxes[props.side].top : box?.top) ?? 0}
            values={plan!.values}
            sides={!!two}
            onSide={props.onSide}
            onInlay={props.onInlay}
            onEndEdit={props.onEndEdit}
          />
        )}
      </li>
    );
  };

  return (
    <aside className="panel panel-right" aria-label="CAM panel">
      <div className="cam-head">
        <span className="cam-title">{props.nestSetup ? 'Nest' : props.inlaySetup ? 'Inlay' : 'CAM'}</span>
        <button className="ib" onClick={onToggle} aria-label="Collapse CAM panel" title="Collapse">
          <Icon name="right" width={2} />
        </button>
      </div>
      {props.nestSetup ?? props.inlaySetup ?? (
        <>
          <div className="sec-head">
            <span className="lbl">Stock</span>
            {stock && sections.has('boards') && (
              <div className="sec-actions">
                {props.onAddSide && (
                  <button className="btn small" onClick={props.onAddSide}>
                    Add side
                  </button>
                )}
                <button className="btn small" onClick={props.onAddBoard}>
                  Add stock
                </button>
              </div>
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
                      {on && two && (
                        <span className="tp-sub">
                          Z zero {setup.stock.zZero} · X/Y {sideZeroName(setup.stock, props.side, u).toLowerCase()}
                        </span>
                      )}
                      {on &&
                        turning.map((line) => (
                          <span key={line} className="tp-sub">
                            {line}
                          </span>
                        ))}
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
                  Z zero {stock.zZero} · X/Y {(two ? sideZeroName(stock, props.side, u) : zeroName(stock.xyZero, u)).toLowerCase()}
                </div>
                {turning.map((line) => (
                  <div key={line} className="muted">
                    {line}
                  </div>
                ))}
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
              {stock && sections.has('boards') && (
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
                  {[...allOps, ...(doc.reliefs ? CARVE_OPS : [])].map((o) => (
                    <option key={o} value={o}>
                      {OP_NAMES[o]}
                    </option>
                  ))}
                  {sections.has('inlays') && <option value="inlay">Inlay</option>}
                </select>
                <button className={'btn small' + (suggesting ? ' on' : '')} aria-pressed={suggesting} onClick={() => setSuggesting(!suggesting)}>
                  Suggest
                </button>
              </>
            )}
          </div>
          {two && (
            <div className="side-tabs seg-group" role="group" aria-label="Side">
              {SIDES.map((s) => {
                const on = plan!.rows.filter((r) => r.side === s);
                const bad = on.some((r) => r.toolpath?.enabled && r.error);
                return (
                  <button key={s} className={'seg' + (props.side === s ? ' on' : '') + (bad ? ' bad' : '')} aria-pressed={props.side === s} onClick={() => props.onSide(s)}>
                    {SIDE_NAMES[s]} ({on.length})
                  </button>
                );
              })}
            </div>
          )}
          <div className="cam-body">
            {!stock && (
              <div className="empty">
                Set up stock first
                {doc.toolpaths.length > 0 && <div data-testid="kept-toolpaths">{doc.toolpaths.length === 1 ? '1 toolpath kept' : `${doc.toolpaths.length} toolpaths kept`}</div>}
              </div>
            )}
            {stock && props.pendingOp && (
              <div className="tp-pending" role="status" data-testid="tp-pending">
                <span className="grow">New {OP_NAMES[props.pendingOp]}: pick the shapes to cut</span>
                <button className="btn small" onClick={() => props.onShapePick(null)}>
                  Cancel
                </button>
              </div>
            )}
            {stock && plan && shown.length === 0 && proposals.length === 0 && !props.pendingOp && <div className="empty">{suggesting ? 'Nothing to suggest' : 'No toolpaths'}</div>}
            {shown.length > 0 && <ul className="tp-list">{shown.map((r, i) => row(r, false, i))}</ul>}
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
                        <div className="tp-sub">{s.kind === 'cut' ? 'Cut from the bottom, but the stock is set to one side' : 'Not cut'}</div>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <Calculating state={props.planning} carving={underWay !== undefined} onStop={props.onStopPlanning} onGo={props.onPlan} />
          {typeof props.tiles === 'string' && (
            <div className="form-error" role="alert">
              {props.tiles}
            </div>
          )}
          {props.simProblems.map((m) => (
            <div key={m} className="form-error" role="alert">
              {m}
            </div>
          ))}
          {sections.has('machines') && (<div className="machine-row">
            <label className="form-label" htmlFor="machine">
              Machine
            </label>
            <select
              id="machine"
              className="fld grow"
              value={props.machine.id}
              onChange={(e) => {
                const m = MACHINES.find((x) => x.id === e.target.value);
                if (m) props.onMachine(m);
              }}
            >
              {MACHINES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>)}
          <div className="cam-foot">
            <span className="grow muted" data-testid="cam-total">
              Total {formatTime(plan ? totalSeconds(plan) : 0)}
            </span>
            <button className={'btn' + (props.simulating ? ' on' : '')} disabled={props.simBusy || (!canSave && !props.simulating)} aria-pressed={props.simulating} onClick={props.onSimulate}>
              {props.simBusy ? 'Simulating…' : props.simulating ? 'Stop' : 'Simulate'}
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

const CUT_NAMES = { rpm: 'spindle', feed: 'feed', plunge: 'plunge', stepdown: 'pass depth', stepover: 'stepover' } as const;
/** Material to leave may be negative: that cuts past the line. */
const within: Accept = (v) => (Math.abs(v) <= 25.4 ? v : 'Must be within 1"');
const rampSlope: Accept = (v) => (validRampAngle(v) ? v : 'Must be 0.5° to 45°');

/** A toolpath's own numbers, leaving out the ones it doesn't set. */
function defined(tp: Toolpath): CutNumbers {
  const out: { -readonly [K in keyof CutNumbers]: CutNumbers[K] } = {};
  for (const k of CUT_KEYS) if (tp[k] !== undefined) out[k] = tp[k];
  return out;
}

const NUMS_OPEN = 'billdcam.bitNumbers.open';

/** A feed rate as the box shows it. */
const rateText = (x: number | undefined, u: Units) => (x === undefined ? '' : u === 'in' ? (x / 25.4).toFixed(1) : x.toFixed(0));

/** The bit's numbers on one line, for when they're folded away. */
function numbersLine(c: CutNumbers, u: Units, stepover: boolean): string {
  const speed = u === 'in' ? 'in/min' : 'mm/min';
  const rate = (v: number) => (u === 'in' ? (v / 25.4).toFixed(1) : v.toFixed(0));
  return [
    c.rpm !== undefined && `${c.rpm} rpm`,
    c.feed !== undefined && `${rate(c.feed)} ${speed}`,
    c.stepdown !== undefined && `${formatLength(c.stepdown, u)} pass`,
    stepover && c.stepover !== undefined && `${Math.round(c.stepover * 100)}% over`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Where the cut starts and how deep it goes, drawn on a slice of the stock. */
function DepthDiagram(props: { units: Units; start: number | null; depth: number | null; through: boolean }) {
  const s = props.start ?? 0;
  const d = props.depth ?? 0;
  const total = Math.max(s + d, 1e-9);
  // The cut sits in a block a bit deeper than it, unless it goes right through.
  const h = 46;
  const scale = (h - 8) / (props.through ? total : total * 1.25);
  const y0 = 4;
  const ys = y0 + s * scale;
  const yd = ys + d * scale;
  // Labels sit in a column on the right, each at its own line but never on top of the one above.
  const yTop = y0 + 3;
  const yStart = Math.max(ys + 3, yTop + 10);
  const yCut = Math.max((ys + yd) / 2 + 3, (s > 0 ? yStart : yTop) + 10);
  return (
    <div className="depth-diagram" aria-hidden="true">
      <svg width="170" height={Math.max(h, yCut + 2) + 2} viewBox={`0 0 170 ${Math.max(h, yCut + 2) + 2}`}>
        <path d={`M4 ${y0} H40 V${ys} ${s > 0 ? 'H44 ' : ''}V${yd} H76 V${ys} ${s > 0 ? 'H80 ' : ''}V${y0} H112 V${props.through ? yd : h} H4 Z`} className="dd-stock" />
        <line x1="2" x2="114" y1={y0} y2={y0} className="dd-top" />
        {s > 0 && <line x1="40" x2="114" y1={ys} y2={ys} className="dd-start" />}
        <line x1="60" x2="60" y1={ys} y2={yd} className="dd-arrow" />
        <line x1="60" x2="114" y1={(ys + yd) / 2} y2={(ys + yd) / 2} className="dd-lead" />
        <text x="118" y={yTop}>Top</text>
        {s > 0 && <text x="118" y={yStart}>Start</text>}
        <text x="118" y={yCut}>Cut depth</text>
      </svg>
    </div>
  );
}

/** A depth box: the toolpath's own depth or equation, else what its feature gives. */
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
  onSet(v: { value?: number; expr?: string }): boolean;
}) {
  const { lookup } = useContext(BoxNamesContext);
  const now = props.expr === undefined ? props.value ?? props.fallback : evalLength(props.expr, props.units, lookup);
  return (
    <OptLength
      label={props.label}
      units={props.units}
      mm={typeof now === 'number' ? now : undefined}
      wrong={typeof now === 'string' ? now : undefined}
      zero={props.zero}
      placeholder={props.placeholder}
      grow
      linked
      expr={props.expr}
      onValue={(value, expr) => props.onSet(expr ? { expr } : { value })}
    />
  );
}

/** Boxes in a toolpath can use the model's values (Pocket1.depth) as well as variables. */
function Settings(props: SettingsProps) {
  const names = useContext(BoxNamesContext);
  const own = useMemo(() => ({ ...names, lookup: props.values }), [names, props.values]);
  return (
    <BoxNamesContext.Provider value={own}>
      <SettingsForm {...props} />
    </BoxNamesContext.Provider>
  );
}

interface SettingsProps {
  doc: BilldDocument;
  row: PlannedRow;
  tp: Toolpath;
  send(cmd: Command): boolean;
  picking: boolean;
  onPicking(on: boolean): void;
  pickingDepth: boolean;
  onPickDepth(on: boolean): void;
  pickingTabs?: boolean;
  onPickTabs?(on: boolean): void;
  onSavedToBit(): void;
  onOpenBits(): void;
  /** Model height of the stock top, mm. */
  stockTop: number;
  values: NameLookup;
  /** A two-sided job. */
  sides: boolean;
  onSide(side: Side): void;
  onInlay(id: string): void;
  onEndEdit?(keep: boolean): void;
}

function SettingsForm(props: SettingsProps) {
  const sections = useContext(SectionsContext);
  const { doc, row, send } = props;
  // The toolpath with its equations worked out, so boxes and hints show real numbers.
  const tp: Toolpath = { ...props.tp, ...row.spec };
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
  /** Its shapes and depths come from the V-carve it clears, or the pocket it follows. */
  const isClearing = tp.clears !== undefined || tp.rest !== undefined;
  const rest = restFor(doc.toolpaths, tp.id);
  const clearing = isCarve ? clearingFor(doc.toolpaths, tp.id) : undefined;
  const isProfile = tp.op !== 'pocket' && !isCarve && !tp.carve;
  const model = doc.reliefs?.find((r) => r.id === tp.carve?.relief);
  const depthName = isCarve ? 'Flat depth' : tp.carve ? 'Max depth' : 'Cut depth';
  const f = row.feature;
  const cut = { ...base, ...defined(tp) };
  const startEval = tp.startDepthExpr ? evalLength(tp.startDepthExpr, u, props.values) : tp.startDepth ?? (f ? Math.max(0, props.stockTop - f.top) : 0);
  const startNow = typeof startEval === 'number' ? startEval : null;
  const own = CUT_KEYS.some((k) => tp[k] !== undefined);
  const bf = tp.bottomFinish;
  const sf = tp.sideFinish;
  // The bit's numbers fold away under it, and stay as they were left; open while one is missing.
  const [numsOpen, setNumsOpen] = useState(() => localStorage.getItem(NUMS_OPEN) !== '0');
  const missing = needed.some((k) => cut[k] === undefined);
  const showNums = numsOpen || missing;
  /** A box that keeps equations under `key`. */
  const linked = (key: string) => ({ linked: true, expr: tp.exprs?.[key] });
  // A new toolpath still needs its depth: that box is ready to type in.
  const depthRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tp.shapes?.length && !tp.carve && !isCarve && tp.cutDepth === undefined && !tp.cutDepthExpr) depthRow.current?.querySelector('input')?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="tp-settings form">
      <div className="form-row">
        <span className="form-label">Name</span>
        <TextField label="Toolpath name" value={tp.name} onValue={(v) => patch({ name: v })} />
      </div>
      {tp.carve && <CarveSettings doc={doc} tp={tp} tool={tool} stepover={tp.stepover ?? base.stepover} patch={patch} />}
      {tp.shapes && !tp.carve && (
        <div className="form-row">
          <span className="form-label">Shapes</span>
          <span className="grow">{tp.shapes.length === 0 ? 'None picked' : tp.shapes.length === 1 ? '1 shape' : `${tp.shapes.length} shapes`}</span>
          <button className={'btn small face-pick' + (props.picking ? ' on' : '')} aria-pressed={props.picking} onClick={() => props.onPicking(!props.picking)}>
            Pick shapes
          </button>
        </div>
      )}
      {props.sides && (tp.shapes || f?.kind === 'hole' || f?.kind === 'outline') && (
        <div className="form-row">
          <span className="form-label">Cut from</span>
          <Seg
            label="Cut from"
            value={tp.side ?? 'top'}
            options={[
              ['top', 'Top'],
              ['bottom', 'Bottom'],
            ]}
            onChange={(v) => patch({ side: v === 'bottom' ? 'bottom' : undefined }) && props.onSide(v)}
          />
        </div>
      )}
      {!isClearing && !tp.inlay && (
        <>
          {!tp.carve && (
            <div className="form-row">
              <span className={'form-label' + (tp.startDepth !== undefined || tp.startDepthExpr ? ' changed' : '')}>Start below top</span>
              <DepthField
                label="Start depth"
                units={u}
                zero
                value={tp.startDepth}
                expr={tp.startDepthExpr}
                fallback={f ? Math.max(0, props.stockTop - f.top) : 0}
                onSet={(v) => patch({ startDepth: v.value, startDepthExpr: v.expr, startDepthUnits: undefined })}
              />
            </div>
          )}
          <div className="form-row" ref={depthRow}>
            <span className={'form-label' + (tp.cutDepth !== undefined || tp.cutDepthExpr ? ' changed' : '')}>{depthName}</span>
            <DepthField
              label={depthName}
              placeholder={isCarve ? 'Full' : undefined}
              units={u}
              value={tp.cutDepth}
              expr={tp.cutDepthExpr}
              fallback={f ? f.top - f.bottom : model && model.depth + model.size[2]}
              onSet={(v) => patch({ cutDepth: v.value, cutDepthExpr: v.expr, cutDepthUnits: undefined })}
            />
            {!tp.carve && !isCarve && (
              <button className={'btn small face-pick' + (props.pickingDepth ? ' on' : '')} aria-pressed={props.pickingDepth} title="Click a floor or top in the drawing" onClick={() => props.onPickDepth(!props.pickingDepth)}>
                Pick face
              </button>
            )}
          </div>
          {!tp.carve && <DepthDiagram units={u} start={startNow} depth={row.depth} through={row.through} />}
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
      <div className="form-row">
        <button
          className="btn small nums-toggle"
          aria-expanded={showNums}
          disabled={missing}
          onClick={() => {
            localStorage.setItem(NUMS_OPEN, numsOpen ? '0' : '1');
            setNumsOpen(!numsOpen);
          }}
        >
          {showNums ? '▾' : '▸'} Bit parameters
        </button>
        {!showNums && <span className="grow muted nums-sum">{numbersLine(cut, u, needsStepover(tp))}</span>}
      </div>
      {showNums && starting.length > 0 && <div className="starting">Starting values{starting.length < needed.length && `: ${starting.map((k) => CUT_NAMES[k]).join(', ')}`}</div>}
      {showNums && <CutFields
        units={u}
        value={cut}
        changed={(k) => tp[k] !== undefined}
        flutes={tool?.flutes ?? 2}
        pocket={needsStepover(tp)}
        noChip
        noStepdown={!isClearing && !tp.carve && !tp.inlay}
        exprs={tp.exprs ?? {}}
        onChange={(k, v, e) => patch({ [k]: v === undefined || (v === base[k] && !e) ? undefined : v, exprs: { [k]: e } })}
      />}
      {tp.op !== 'relief3dFinish' && (!isCarve || needsStepover(tp)) && (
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
      {isCarve && sections.has('clearing') && (needsStepover(tp) || clearing) && (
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
      {takesRest(tp) && f?.kind !== 'surface' && f?.kind !== 'pins' && sections.has('rest') && (
        <label className="form-row check">
          <input type="checkbox" checked={!!rest} disabled={!rest && !restBit(tp, m)} onChange={(e) => send({ type: 'setRest', id: tp.id, toolId: e.target.checked ? restBit(tp, m) : null })} />
          <span>Rest machining</span>
          {!rest && !restBit(tp, m) && <span className="muted">no smaller end mill</span>}
        </label>
      )}
      {rest && (
        <div className="form-row one sub">
          <span className="form-label">Bit</span>
          <select className="fld grow" aria-label="Rest bit" value={rest.toolId} onChange={(e) => send({ type: 'setRest', id: tp.id, toolId: e.target.value })}>
            {toolGroups(m.tools.filter((t) => (t.type === 'flat' && t.diameter < (tool?.diameter ?? Infinity) - 1e-6) || t.id === rest.toolId)).flatMap((g) => g.tools).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} (⌀ {formatLength(t.diameter, u)})
              </option>
            ))}
          </select>
        </div>
      )}
      {rest && (
        // Bill (12-27): the rest toolpath does its own job: it assumes a bit this size went first, whatever else is ticked.
        <div className="form-row sub">
          <span className={'form-label' + (rest.restFrom !== undefined ? '' : ' changed')}>After ⌀</span>
          <OptLength label="Bigger bit diameter" mm={rest.restFrom ?? tool?.diameter} units={u} onValue={(v) => send({ type: 'updateToolpath', id: rest.id, patch: { restFrom: v } })} />
        </div>
      )}
      {!isCarve && sections.has('ramps') && tp.op !== 'relief3dFinish' && (
        <label className="form-row check">
          <input type="checkbox" checked={!tp.plungeStraight} onChange={(e) => patch({ plungeStraight: e.target.checked ? undefined : true })} />
          <span>Ramp in</span>
        </label>
      )}
      {!isCarve && tp.op !== 'relief3dFinish' && !tp.plungeStraight && (
        <div className="form-row sub">
          <span className="form-label">Angle</span>
          <OptField
            label="Ramp angle"
            value={tp.rampAngle === undefined ? '' : String(tp.rampAngle)}
            placeholder="Auto"
            kind="number"
            accept={rampSlope}
            {...linked('rampAngle')}
            onValue={(v, e) => patch({ rampAngle: v, exprs: { rampAngle: e } })}
          />
          <span className="muted">° max</span>
        </div>
      )}
      {isProfile && (
        <>
          <label className="form-row check">
            <input type="checkbox" checked={tp.tabs > 0} onChange={(e) => patch({ tabs: e.target.checked ? 4 : 0 })} />
            <span>Tabs</span>
          </label>
          {tp.tabs > 0 && (
            // Bill (12-27): evenly spaced or at picked spots, with their own width and height.
            <>
              <div className="form-row sub">
                <span className="form-label">Place</span>
                <Seg
                  label="Tab placing"
                  value={tp.tabPoints ? 'picked' : 'even'}
                  options={[
                    ['even', 'Even'],
                    ['picked', 'Picked'],
                  ]}
                  onChange={(v) => {
                    patch({ tabPoints: v === 'picked' ? (tp.tabPoints ?? []) : undefined });
                    props.onPickTabs?.(v === 'picked');
                  }}
                />
              </div>
              {tp.tabPoints ? (
                <div className="form-row sub">
                  <span className="form-label">Spots</span>
                  <button className={'btn small face-pick' + (props.pickingTabs ? ' on' : '')} aria-pressed={!!props.pickingTabs} title="Click on the cut in the drawing" onClick={() => props.onPickTabs?.(!props.pickingTabs)}>
                    {props.pickingTabs ? 'Done' : 'Pick spots'}
                  </button>
                  <span className="muted">{tp.tabPoints.length === 1 ? '1 tab' : `${tp.tabPoints.length} tabs`}</span>
                  {tp.tabPoints.length > 0 && (
                    <button className="btn small" onClick={() => patch({ tabPoints: [] })}>
                      Clear
                    </button>
                  )}
                </div>
              ) : (
                <div className="form-row sub">
                  <span className="form-label">Number</span>
                  <NumField label="Number of tabs" value={String(tp.tabs)} kind="number" accept={whole(1, 32)} {...linked('tabs')} onValue={(v, e) => patch({ tabs: v, exprs: { tabs: e } })} />
                </div>
              )}
              <div className="form-row sub">
                <span className={'form-label' + (tp.tabWidth !== undefined ? ' changed' : '')}>Width</span>
                <OptLength label="Tab width" mm={tp.tabWidth ?? m.tabWidth} units={u} onValue={(v) => patch({ tabWidth: v === undefined || Math.abs(v - m.tabWidth) < 1e-9 ? undefined : v })} />
              </div>
              <div className="form-row sub">
                <span className={'form-label' + (tp.tabHeight !== undefined ? ' changed' : '')}>Height</span>
                <OptLength label="Tab height" mm={tp.tabHeight ?? m.tabHeight} units={u} onValue={(v) => patch({ tabHeight: v === undefined || Math.abs(v - m.tabHeight) < 1e-9 ? undefined : v })} />
              </div>
              {/* Bill (1-2): slopes on and off the tab keep the bit moving. */}
              <div className="form-row sub">
                <span className="form-label">Shape</span>
                <Seg
                  label="Tab shape"
                  value={tp.tabShape ?? 'square'}
                  options={[
                    ['square', 'Square'],
                    ['angled', 'Angled'],
                    ['domed', 'Domed'],
                  ]}
                  onChange={(v) => patch({ tabShape: v === 'square' ? undefined : v })}
                />
              </div>
            </>
          )}
        </>
      )}
      {!isClearing && !tp.carve && !tp.inlay && (
        // Bill's pocket panel (12-27), in place of Advanced: each part is a tick that opens its numbers.
        <>
          <label className="form-row check">
            <input type="checkbox" checked={!tp.singleDepth} onChange={(e) => patch({ singleDepth: e.target.checked ? undefined : true })} />
            <span>Multiple depths</span>
          </label>
          {(!tp.singleDepth || cut.stepdown === undefined) && (
            <div className="form-row sub">
              <span className={'form-label' + (tp.stepdown !== undefined ? ' changed' : '')}>Pass depth</span>
              <OptLength label="Pass depth" mm={cut.stepdown} units={u} {...linked('stepdown')} onValue={(v, e) => patch({ stepdown: v === base.stepdown && !e ? undefined : v, exprs: { stepdown: e } })} />
            </div>
          )}
          {(!tp.singleDepth || cut.stepdown === undefined) && (
            // Bill (12-28): off, every pass is the depth typed and the last one smaller; on, all the same.
            <label className="form-row check sub">
              <input type="checkbox" checked={!!tp.evenPasses} onChange={(e) => patch({ evenPasses: e.target.checked ? true : undefined })} />
              <span>Even passes</span>
            </label>
          )}
          {tp.op === 'pocket' && (
            <>
              <label className="form-row check">
                <input type="checkbox" checked={!!bf} onChange={(e) => patch({ bottomFinish: e.target.checked ? { passes: 1, leave: Math.min(0.5, (cut.stepdown ?? 2) / 4) } : undefined })} />
                <span>Finishing stepdown</span>
              </label>
              {bf && (
                <div className="form-row sub">
                  <span className="form-label">Depth</span>
                  <OptLength label="Finishing stepdown depth" mm={bf.leave} units={u} zero {...linked('bottom.leave')} onValue={(v, e) => patch({ bottomFinish: { ...bf, leave: v ?? 0 }, exprs: { 'bottom.leave': e } })} />
                  <span className="muted">last pass</span>
                </div>
              )}
              {/* Set in an older job: shown, so nothing hidden changes the cut. */}
              {bf && (bf.passes > 1 || tp.exprs?.['bottom.passes']) && (
                <div className="form-row sub">
                  <span className="form-label">Passes</span>
                  <NumField label="Finishing stepdown passes" value={String(bf.passes)} kind="number" accept={whole(1, 10)} {...linked('bottom.passes')} onValue={(v, e) => patch({ bottomFinish: { ...bf, passes: v }, exprs: { 'bottom.passes': e } })} />
                </div>
              )}
              {bf && (bf.stepover !== undefined || tp.exprs?.['bottom.stepover']) && (
                <div className="form-row sub">
                  <span className="form-label">Stepover</span>
                  <OptPercent label="Finishing stepdown stepover" value={bf.stepover} {...linked('bottom.stepover')} onValue={(v, e) => patch({ bottomFinish: { ...bf, stepover: v }, exprs: { 'bottom.stepover': e } })} />
                  <span className="muted">% of diameter</span>
                </div>
              )}
            </>
          )}
          {!isCarve && <label className="form-row check">
            <input type="checkbox" checked={!!sf} onChange={(e) => patch({ sideFinish: e.target.checked ? { passes: 1, reverse: false, step: Math.min(0.25, tool ? tool.diameter * 0.05 : 0.25) } : undefined })} />
            <span>Side finishing passes</span>
          </label>}
          {!isCarve && sf && (
            <>
              <div className="form-row sub">
                <span className="form-label">Passes</span>
                <NumField label="Side finish passes" value={String(sf.passes)} kind="number" accept={whole(1, 10)} {...linked('side.passes')} onValue={(v, e) => patch({ sideFinish: { ...sf, passes: v }, exprs: { 'side.passes': e } })} />
              </div>
              <div className="form-row sub">
                <span className="form-label">Stepover</span>
                <OptLength label="Side finish stepover" mm={sf.step} units={u} {...linked('side.step')} onValue={(v, e) => patch({ sideFinish: { ...sf, step: v }, exprs: { 'side.step': e } })} />
                <span className="muted">each pass</span>
              </div>
              {(sf.depth !== undefined || tp.exprs?.['side.depth']) && (
                <div className="form-row sub">
                  <span className="form-label">Pass depth</span>
                  <OptLength label="Side finish pass depth" mm={sf.depth} placeholder={cut.stepdown} units={u} {...linked('side.depth')} onValue={(v, e) => patch({ sideFinish: { ...sf, depth: v }, exprs: { 'side.depth': e } })} />
                </div>
              )}
              <div className="form-row sub">
                <span className="form-label">Feed</span>
                <OptField label="Side finish feed rate" value={rateText(sf.feed, u)} placeholder={rateText(cut.feed, u)} kind="rate" accept={above} onValue={(v) => patch({ sideFinish: { ...sf, feed: v === undefined || v === cut.feed ? undefined : v } })} />
                <span className="muted">{u === 'in' ? 'in/min' : 'mm/min'}</span>
              </div>
              <label className="form-row check sub">
                <input type="checkbox" checked={!!sf.repeat} onChange={(e) => patch({ sideFinish: { ...sf, repeat: e.target.checked || undefined } })} />
                <span>Repeat last pass</span>
              </label>
              {sf.reverse && (
                <label className="form-row check sub">
                  <input type="checkbox" checked onChange={() => patch({ sideFinish: { ...sf, reverse: false } })} />
                  <span>Reverse</span>
                </label>
              )}
            </>
          )}
        </>
      )}
      {!isCarve && sections.has('leave') && !isClearing && !tp.inlay && (
        <>
          {f?.kind !== 'surface' && (
            <div className="form-row">
              <span className="form-label">Leave on sides</span>
              <OptField
                label="Material to leave on sides"
                value={tp.leaveSides === undefined ? '' : formatLength(tp.leaveSides, u, false)}
                placeholder="0"
                kind="length"
                accept={within}
                {...linked('leaveSides')}
                onValue={(v, e) => patch({ leaveSides: v === 0 && !e ? undefined : v, exprs: { leaveSides: e } })}
              />
              {(tp.leaveSides ?? 0) < 0 && <span className="muted">past the line</span>}
            </div>
          )}
          <div className="form-row">
            <span className="form-label">Leave on bottom</span>
            <OptField
              label="Material to leave on bottom"
              value={tp.leaveBottom === undefined ? '' : formatLength(tp.leaveBottom, u, false)}
              placeholder="0"
              kind="length"
              accept={within}
              {...linked('leaveBottom')}
              onValue={(v, e) => patch({ leaveBottom: v === 0 && !e ? undefined : v, exprs: { leaveBottom: e } })}
            />
            {(tp.leaveBottom ?? 0) < 0 && <span className="muted">{row.depth !== null && row.through ? 'into the spoilboard' : 'below the depth'}</span>}
          </div>
        </>
      )}
      <div className="form-row">
        {own && (
          <>
            <button
              className="btn small"
              title="Make these numbers the bit's numbers for this material"
              onClick={() => send({ type: 'saveToBit', id: tp.id, numbers: defined(tp) }) && props.onSavedToBit()}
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
      {props.onEndEdit && (
        // Bill (12-30): changes show as they are made; Save keeps them, Cancel puts the toolpath back as it was.
        <div className="form-row tp-foot">
          <span className="grow" />
          <button className="btn" onClick={() => props.onEndEdit!(false)}>
            Cancel
          </button>
          <button className="btn pri" onClick={() => props.onEndEdit!(true)}>
            Save
          </button>
        </div>
      )}
    </div>
  );
}
