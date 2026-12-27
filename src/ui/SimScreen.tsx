// The simulator: its own screen, fed only by G-code. It plays the open job's
// files, or files saved by any program. What a file doesn't say (the board, the
// bits) is asked for here, and every line it can't follow is listed.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { SimBit } from '../cam/bitCut';
import type { BitShape, GcodeMotion } from '../cam/gcode';
import type { Playback, SimTile } from '../cam/playback';
import { playInBackground, readInBackground } from '../cam/simRunner';
import { createGrid, type SimHit } from '../cam/sim';
import { type SimFace, type Simulated } from '../cam/simulateJob';
import { cutExtent, gridCell, gridSides, guessStock, stockSides, type SimStock } from '../cam/simStock';
import type { Side } from '../core/model';
import { formatLength, type Units } from '../core/units';
import { SimCanvas, type SimPreset } from '../views/SimCanvas';
import { BoxNamesContext, LengthField, OptField, OptLength, Seg } from './fields';
import { Icon } from './icons';
import { SIDE_NAMES } from './CamPanel';
import { openGcodeFiles } from './platform';
import { SimBar } from './SimBar';

/** The open job, ready to play. */
export interface SimJob {
  /** What can be played, face by face. Empty for 3D carving, which has too many moves to play. */
  readonly faces: readonly SimFace[];
  /** Works out the finished part, for a job that can't be played or is cut from both sides. */
  readonly finish?: () => Promise<Simulated | string>;
  /** Things to know before cutting, such as wood left above a toolpath's start. */
  readonly notes?: readonly string[];
}

interface Props {
  /** The open job's G-code, or why it has none. */
  job: SimJob | string;
  units: Units;
  /** Ask for files straight away instead of playing the job. */
  openFirst: boolean;
  onClose(): void;
}

type DraftBit = Partial<SimBit>;

interface Loaded {
  readonly id: number;
  readonly name: string;
  readonly text: string;
  /** Units used when the file doesn't say. */
  readonly assume: Units;
  readonly motion: GcodeMotion;
  readonly bits: readonly DraftBit[];
  /** The open job's, when it is longer than the machine. */
  readonly tile?: SimTile;
}

const SHAPES: readonly (readonly [BitShape, string])[] = [
  ['flat', 'End mill'],
  ['ball', 'Ball nose'],
  ['vbit', 'V-bit'],
];
let nextId = 1;

interface ToLoad {
  readonly name: string;
  readonly text: string;
  readonly assume: Units;
  /** The job says which bit it is. */
  readonly bit?: SimBit;
  readonly tile?: SimTile;
}

async function load(list: readonly ToLoad[], at: (done: number) => void, signal: AbortSignal): Promise<Loaded[]> {
  const motions = await readInBackground(list.map((f) => ({ text: f.text, assume: f.assume, name: f.name.replace(/\.[^.]+$/, '') })), at, signal);
  return list.map(({ name, text, assume, bit, tile }, i) => ({ id: nextId++, name, text, assume, tile, motion: motions[i]!, bits: motions[i]!.tools.map((t) => bit ?? t.hint) }));
}

const complete = (b: DraftBit) => !!b.type && !!b.diameter && (b.type !== 'vbit' || !!b.angle);

export function SimScreen({ job, units: jobUnits, openFirst, onClose }: Props) {
  const faces = typeof job === 'string' ? [] : job.faces;
  const finish = typeof job === 'string' ? undefined : job.finish;
  const [files, setFiles] = useState<readonly Loaded[]>([]);
  /** What is under way, and how far along, 0 to 1. */
  const [busy, setBusy] = useState<{ what: 'Reading' | 'Simulating'; done: number } | null>(openFirst ? null : { what: 'Reading', done: 0 });
  /** The run was cancelled; asking again counts it up. */
  const [stopped, setStopped] = useState(false);
  const [runs, setRuns] = useState(0);
  const reading = useRef(new AbortController());
  const running = useRef(new AbortController());
  const [own, setOwn] = useState(!openFirst && typeof job !== 'string');
  /** The face of the open job that is shown, or the finished part. */
  const [face, setFace] = useState<Side | 'done'>(faces[0]?.side ?? 'done');
  const [finished, setFinished] = useState<Simulated | null>(null);
  /** The board as set by the user or the job; null while it is still estimated from the files. */
  const [set, setStock] = useState<SimStock | null>(openFirst || typeof job === 'string' ? null : (faces[0]?.stock ?? null));
  const [play, setPlay] = useState<Playback | null>(null);
  const [speed, setSpeed] = useState(10);
  const [look, setLook] = useState<{ from: SimPreset }>({ from: 'iso' });
  const [error, setError] = useState<string | null>(null);

  const units = own ? jobUnits : files.map((f) => f.motion.units ?? f.assume)[0] ?? jobUnits;
  const extent = useMemo(() => cutExtent(files), [files]);
  const stock = useMemo(() => set ?? (extent && guessStock(extent)), [set, extent]);
  const sides = useMemo(() => stock && stockSides(stock), [stock]);
  const ready = files.length > 0 && files.every((f) => f.bits.every(complete));

  /** Read files, then put them on screen with `use`. Newer ones take over from older. */
  const read = async (list: readonly ToLoad[], use: (loaded: Loaded[]) => void) => {
    reading.current.abort();
    const { signal } = (reading.current = new AbortController());
    setStopped(false);
    setBusy({ what: 'Reading', done: 0 });
    try {
      const loaded = await load(list, (done) => !signal.aborted && setBusy({ what: 'Reading', done }), signal);
      if (signal.aborted) return;
      setBusy(null);
      use(loaded);
    } catch (e) {
      if (signal.aborted) return;
      setBusy(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const cancel = () => {
    reading.current.abort();
    running.current.abort();
    setBusy(null);
    setStopped(true);
  };
  const showFace = (side: Side | 'done') => {
    const f = faces.find((x) => x.side === side);
    setFace(side);
    setFiles([]);
    void read(f?.files.map((x) => ({ ...x, assume: jobUnits })) ?? [], setFiles);
    setOwn(true);
    setStock(f?.stock ?? null);
    setError(null);
  };
  const showJob = () => showFace(faces[0]?.side ?? 'done');
  useEffect(() => {
    if (!own || !finish || finished) return;
    let on = true;
    void finish().then((r) => on && (typeof r === 'string' ? setError(r) : setFinished(r)));
    return () => {
      on = false;
    };
  }, [own]);
  const still = own && face === 'done' ? (finished?.grid ?? null) : null;
  /** Every face's, once the whole job is worked out. */
  const hits = own ? (finished?.hits ?? play?.bodyHits ?? []) : [];
  const open = async () => {
    try {
      const picked = await openGcodeFiles();
      if (!picked.length) return;
      await read(picked.map((f) => ({ ...f, assume: jobUnits })), (next) => {
        setError(null);
        // Opening files replaces the job, but adds to files already open: one job is often several files.
        setFiles((old) => (own ? next : [...old, ...next]));
        if (own) setStock(null);
        setOwn(false);
      });
    } catch (e) {
      setError(String(e));
    }
  };
  useEffect(() => {
    if (openFirst) void open();
    else showJob();
    return () => {
      reading.current.abort();
      running.current.abort();
    };
  }, []);

  useEffect(() => {
    setPlay(null);
    if (!ready || !sides || !files.some((f) => f.motion.speed.length)) return;
    const { signal } = (running.current = new AbortController());
    setStopped(false);
    setBusy({ what: 'Simulating', done: 0 });
    const grid = createGrid(sides, sides.bottom, sides.top, gridCell(sides));
    const list = files.map((f) => ({ name: f.name, motion: f.motion, tile: f.tile, bits: f.bits.map((b, i) => ({ ...(b as SimBit), name: bitName(b, f, i, units) })) }));
    playInBackground(grid, list, (done) => !signal.aborted && setBusy({ what: 'Simulating', done }), signal).then(
      (p) => {
        if (signal.aborted) return;
        setBusy(null);
        setPlay(p);
        setError(null);
      },
      (e) => {
        if (signal.aborted) return;
        setBusy(null);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      running.current.abort();
      // Unless files are being read by now.
      setBusy((b) => (b?.what === 'Simulating' ? null : b));
    };
  }, [files, sides, ready, runs]);

  const change = (id: number, patch: (f: Loaded) => Loaded) => setFiles(files.map((f) => (f.id === id ? patch(f) : f)));
  const setBit = (id: number, i: number, patch: DraftBit) => change(id, (f) => ({ ...f, bits: f.bits.map((b, n) => (n === i ? { ...b, ...patch } : b)) }));
  const move = (i: number, by: number) => {
    const next = [...files];
    const [f] = next.splice(i, 1);
    next.splice(i + by, 0, f!);
    setFiles(next);
  };
  const putStock = (patch: Partial<SimStock>) => stock && setStock({ ...stock, ...patch });
  /** Resizing keeps a zero that is on a corner, an edge or the middle where it is. */
  const resize = (side: 'width' | 'length', v: number) => {
    if (!stock || !(v > 0)) return;
    const zero = side === 'width' ? 'zeroX' : 'zeroY';
    const f = stock[zero] / stock[side];
    const on = [0, 0.5, 1].find((x) => Math.abs(x - f) < 1e-6);
    putStock({ [side]: v, ...(on === undefined ? {} : { [zero]: on * v }) });
  };

  const problems = files.flatMap((f) => f.motion.problems.map((p) => ({ ...p, file: f.name, id: f.id })));
  const under = extent && sides ? sides.bottom - extent.min[2] : 0;
  const outside = extent && sides && (extent.min[0] < sides.minX - 0.01 || extent.min[1] < sides.minY - 0.01 || extent.max[0] > sides.maxX + 0.01 || extent.max[1] > sides.maxY + 0.01);
  const several = files.length > 1;

  // Its own boxes: a file's units, no variables from the job, and errors shown here.
  const boxes = useMemo(() => ({ units, lookup: () => undefined, onError: setError }), [units]);

  return (
    <BoxNamesContext.Provider value={boxes}>
    <div className="sim-screen" role="region" aria-label="Simulator">
      <div className="sim-top">
        <span className="brand">
          Billd<span>CAM</span>
        </span>
        <span className="strong">Simulator</span>
        <span className="grow" />
        <button className={'btn small' + (own ? ' on' : '')} aria-pressed={own} disabled={typeof job === 'string'} title={typeof job === 'string' ? job : undefined} onClick={showJob}>
          This job
        </button>
        <button className="btn small" onClick={() => void open()}>
          Open G-code…
        </button>
        <button className="btn small pri" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="main">
        <main className="canvas-area">
          <SimCanvas play={play} still={still} stock={still ? gridSides(still) : sides} units={units} look={look} />
          {busy ? (
            <div className="sim-note" role="status">
              {busy.what === 'Reading' ? 'Reading G-code' : 'Simulating'} {Math.floor(busy.done * 100)}%
              <progress max={1} value={busy.done} aria-label={busy.what} />
              <button className="btn small" onClick={cancel}>
                Cancel
              </button>
            </div>
          ) : !play && !still && stopped && (own || files.length > 0) ? (
            <div className="sim-note" role="status">
              Not simulated
              <button className="btn small" onClick={() => (files.length > 0 ? setRuns(runs + 1) : showFace(face))}>
                Simulate
              </button>
            </div>
          ) : !play && !still && (
            <div className="sim-note" role="status">
              {own && face === 'done' ? (error ? '' : 'Working…') : files.length === 0 ? 'No G-code open' : !ready ? 'Enter the bits' : !files.some((f) => f.motion.speed.length) ? 'No moves to show' : error ? '' : 'Working…'}
            </div>
          )}
          {play && <SimBar key={play.fileNames.join()} play={play} units={units} speed={speed} onSpeed={setSpeed} />}
          <div className="view-buttons">
            {(['top', 'front', 'iso'] as const).map((v) => (
              <button key={v} className="btn small" onClick={() => setLook({ from: v })}>
                {v === 'top' ? 'Top' : v === 'front' ? 'Front' : 'Iso'}
              </button>
            ))}
          </div>
        </main>
        <aside className="panel panel-right" aria-label="Simulator setup">
          <div className="cam-body">
            {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}
            {own && finish && faces.length > 0 && (
              <Seg<Side | 'done'> label="Simulated side" value={face} options={[...faces.map((f) => [f.side, SIDE_NAMES[f.side]] as const), ['done', 'Finished']]} onChange={showFace} />
            )}
            {own && typeof job !== 'string' && job.notes?.map((n) => (
              <div key={n} className="form-error" role="alert">
                {n}
              </div>
            ))}
            {hits.map((h) => (
              <div key={`${h.part}${h.tool.id}`} className="form-error" role="alert">
                {hitText(h, units)}
              </div>
            ))}
            {problems.length > 0 && (
              <>
                <div className="sec-head">
                  <span className="lbl">Not simulated exactly</span>
                </div>
                <ul className="sim-problems" aria-label="Problems">
                  {problems.map((p) => (
                    <li key={`${p.id}:${p.line}:${p.message}`} className={p.stops ? 'stops' : ''}>
                      <div className="strong">
                        {p.stops && 'Stops here: '}
                        {p.message}
                      </div>
                      <div className="muted">
                        {several && `${p.file}, `}line {p.line} <code>{p.text}</code>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {!(own && face === 'done') && (
              <div className="sec-head">
                <span className="lbl">Files</span>
              </div>
            )}
            {!own && files.length === 0 && <div className="empty">None</div>}
            {files.map((f, n) => (
              <div key={f.id} className="card sim-file" role="group" aria-label={f.name}>
                <div className="form-row">
                  <span className="strong grow sim-part" title={f.name}>
                    {f.name}
                  </span>
                  {!own && several && (
                    <button className="btn small" disabled={n === 0} onClick={() => move(n, -1)}>
                      Up
                    </button>
                  )}
                  {!own && (
                    <button className="ib" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => setFiles(files.filter((x) => x.id !== f.id))}>
                      <Icon name="trash" />
                    </button>
                  )}
                </div>
                {f.motion.units === null && (
                  <div className="form-row">
                    <span className="form-label">Units</span>
                    <Seg
                      label="Units"
                      value={f.assume}
                      options={[
                        ['in', 'in'],
                        ['mm', 'mm'],
                      ]}
                      onChange={(u) => void read([{ name: f.name, text: f.text, assume: u }], ([next]) => setFiles((old) => old.map((x) => (x.id === f.id ? { ...next!, id: x.id } : x))))}
                    />
                    <span className="muted">Not in the file</span>
                  </div>
                )}
                {f.motion.tools.map((t, i) => {
                  const b = f.bits[i]!;
                  if (own)
                    return (
                      <div key={i} className="muted">
                        {bitName(b, f, i, units)}
                      </div>
                    );
                  return (
                    <div key={i} className="sim-bit" role="group" aria-label={t.number === null ? 'Bit' : `T${t.number}`}>
                      <div className="form-row">
                        <span className="form-label">{t.number === null ? 'Bit' : `T${t.number}`}</span>
                        <select className={'fld grow' + (b.type ? '' : ' need')} aria-label="Bit type" value={b.type ?? ''} onChange={(e) => setBit(f.id, i, { type: e.target.value as BitShape })}>
                          {!b.type && <option value="">Pick type</option>}
                          {SHAPES.map(([v, label]) => (
                            <option key={v} value={v}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="form-row">
                        <span className="form-label">Diameter</span>
                        <span className={b.diameter ? '' : 'need'}>
                          <OptLength label="Diameter" mm={b.diameter} units={units} onValue={(v) => setBit(f.id, i, { diameter: v })} />
                        </span>
                        {b.type === 'vbit' && (
                          <>
                            <span className="form-label">Angle</span>
                            <span className={b.angle ? '' : 'need'}>
                              <OptField label="Angle" value={b.angle ? String(b.angle) : ''} kind="number" accept={(v) => (v > 0 && v < 180 ? v : 'Must be between 0 and 180')} onValue={(v) => setBit(f.id, i, { angle: v })} />
                            </span>
                          </>
                        )}
                      </div>
                      {t.hint.text && <div className="muted">{t.hint.text}</div>}
                    </div>
                  );
                })}
              </div>
            ))}
            {stock && (
              <>
                <div className="sec-head">
                  <span className="lbl">Stock</span>
                  {!set && <span className="tag">Estimated</span>}
                </div>
                <div className="form">
                  <div className="form-row">
                    <span className="form-label">Width</span>
                    <LengthField label="Width" mm={stock.width} units={units} disabled={own} onValue={(v) => resize('width', v)} />
                    <span className="form-label">Length</span>
                    <LengthField label="Length" mm={stock.length} units={units} disabled={own} onValue={(v) => resize('length', v)} />
                  </div>
                  <div className="form-row">
                    <span className="form-label">Thickness</span>
                    <LengthField label="Thickness" mm={stock.thickness} units={units} disabled={own} onValue={(v) => v > 0 && putStock({ thickness: v })} />
                  </div>
                  {!own && (
                    <>
                      <div className="form-row">
                        <span className="form-label">Z zero</span>
                        <Seg
                          label="Z zero"
                          value={stock.zZero}
                          options={[
                            ['top', 'Top'],
                            ['bottom', 'Bottom'],
                          ]}
                          onChange={(v) => putStock({ zZero: v })}
                        />
                      </div>
                      <div className="form-row">
                        <span className="form-label">X/Y zero</span>
                        <div className="anchor-grid" role="group" aria-label="X/Y zero">
                          {[1, 0.5, 0].flatMap((fy) =>
                            [0, 0.5, 1].map((fx) => {
                              const on = Math.abs(stock.zeroX - fx * stock.width) < 1e-6 && Math.abs(stock.zeroY - fy * stock.length) < 1e-6;
                              const name = fx === 0.5 && fy === 0.5 ? 'Centre' : `${['Front', 'Middle', 'Back'][fy * 2]} ${['left', 'centre', 'right'][fx * 2]}`;
                              return <button key={`${fx},${fy}`} className={'anchor' + (on ? ' on' : '')} aria-pressed={on} aria-label={name} title={name} onClick={() => putStock({ zeroX: fx * stock.width, zeroY: fy * stock.length })} />;
                            }),
                          )}
                        </div>
                      </div>
                      <div className="form-row">
                        <span className="form-label">From left</span>
                        <LengthField label="Zero from left" mm={stock.zeroX} units={units} onValue={(v) => putStock({ zeroX: v })} />
                        <span className="form-label">From front</span>
                        <LengthField label="Zero from front" mm={stock.zeroY} units={units} onValue={(v) => putStock({ zeroY: v })} />
                      </div>
                    </>
                  )}
                </div>
                {/* The job's own holes for pins go into the spoilboard on purpose. */}
                {under > 0.01 && <div className={own ? 'muted' : 'form-error'}>Cuts {formatLength(under, units)} below the stock</div>}
                {outside && <div className="form-error">Cuts past the edge of the stock</div>}
              </>
            )}
          </div>
          {play && <CodeLines play={play} files={files} />}
        </aside>
      </div>
    </div>
    </BoxNamesContext.Provider>
  );
}

export const hitText = (h: SimHit, units: Units) =>
  h.part === 'nut' ? `The collet nut hits the wood. ${h.tool.name} has to stick out ${formatLength(h.need, units)}` : `The shank hits the wood. ${h.tool.name} needs a cutting length of ${formatLength(h.need, units)}`;

function bitName(b: DraftBit, f: Loaded, i: number, units: Units): string {
  if (b.name) return b.name;
  const n = f.motion.tools[i]!.number;
  const size = b.diameter ? `${formatLength(b.diameter, units)} ` : '';
  return `${n === null ? '' : `T${n} `}${size}${b.type === 'vbit' && b.angle ? `${b.angle}° ` : ''}${SHAPES.find(([v]) => v === b.type)?.[1] ?? 'bit'}`;
}

/** The lines around the one being cut. */
function CodeLines({ play, files }: { play: Playback; files: readonly Loaded[] }) {
  useSyncExternalStore((f) => play.subscribe(f), () => play.time);
  const text = useMemo(() => files.map((f) => f.text.split(/\r\n|\n|\r/)), [files]);
  const now = play.now();
  const lines = text[now.file] ?? [];
  const first = Math.max(1, Math.min(now.line - 4, lines.length - 8));
  return (
    <div className="sim-code" role="group" aria-label="G-code">
      {lines.slice(first - 1, first + 8).map((t, i) => (
        <div key={first + i} className={first + i === now.line ? 'on' : ''} aria-current={first + i === now.line || undefined}>
          <span>{first + i}</span>
          {t}
        </div>
      ))}
    </div>
  );
}
