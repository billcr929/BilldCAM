// Trace a picture, in the right side panel. The preview on the canvas follows
// every setting; nothing goes into the job until Trace.

import { useEffect, useState } from 'react';
import type { Units } from '../core/units';
import type { TraceMode } from '../trace/trace';
import { CUTOUT_FILE } from '../clean/model';
import { above, LengthField, Seg } from './fields';
import type { Cleaning } from './useCleaner';
import type { TraceState } from './useTrace';

/** The touch-up brush. `size` is its width, as a percentage of the picture's shorter side. */
export interface TraceBrush {
  readonly keep: boolean;
  readonly size: number;
}

interface Props {
  units: Units;
  trace: TraceState;
  /** Show the clean-up steps. */
  cleanUp: boolean;
  cropping: boolean;
  onCropping(on: boolean): void;
  brush: TraceBrush | null;
  onBrush(b: TraceBrush | null): void;
  onOpen(): void;
  onTrace(): void;
  onCancel(): void;
}

const MODES: readonly (readonly [TraceMode, string])[] = [
  ['outline', 'Outline'],
  ['centreline', 'Centreline'],
  ['colours', 'Colours'],
];

function Slider(props: { label: string; min: number; max: number; value: number; show?: string; onChange(v: number): void; auto?: { on: boolean; onAuto(): void } }) {
  // Moves at once under the hand; the trace catches up.
  const [value, setValue] = useState(props.value);
  useEffect(() => setValue(props.value), [props.value]);
  return (
    <div className="form-row trace-slider">
      <span className="form-label">{props.label}</span>
      <input
        type="range"
        aria-label={props.label}
        min={props.min}
        max={props.max}
        value={value}
        onChange={(e) => {
          setValue(Number(e.target.value));
          props.onChange(Number(e.target.value));
        }}
      />
      <span className="trace-value">{props.show ?? Math.round(value)}</span>
      {props.auto && (
        <button className={'btn small' + (props.auto.on ? ' on' : '')} aria-label={`${props.label} auto`} aria-pressed={props.auto.on} onClick={props.auto.onAuto}>
          Auto
        </button>
      )}
    </div>
  );
}

const Check = (props: { label: string; on: boolean; onChange(on: boolean): void }) => (
  <label className="check">
    <input type="checkbox" checked={props.on} onChange={(e) => props.onChange(e.target.checked)} />
    {props.label}
  </label>
);

const MB = (n: number) => Math.round(n / 1e6);

/** How far a clean-up has got, with a way to stop it. */
function Working({ cleaning, onStop }: { cleaning: Cleaning; onStop(): void }) {
  // A cut-out gives no progress of its own, so the time shows it is still going.
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [cleaning.step]);
  const part = cleaning.step === 'upscale' ? cleaning.part : cleaning.step === 'download' && cleaning.bytes !== null ? cleaning.bytes / CUTOUT_FILE.bytes : null;
  const text =
    cleaning.step === 'upscale'
      ? `Upscaling… ${Math.round(cleaning.part * 100)}%`
      : cleaning.step === 'cutout'
        ? `Removing background… ${seconds} s`
        : cleaning.step === 'download' && cleaning.bytes !== null
          ? `Downloading… ${MB(cleaning.bytes)} of ${MB(CUTOUT_FILE.bytes)} MB`
          : 'Checking the file…';
  return (
    <div className="trace-working" role="status">
      <span className="grow">{text}</span>
      <button className="btn small" onClick={onStop}>
        Stop
      </button>
      <progress aria-label="Progress" value={part ?? undefined} max={1} />
    </div>
  );
}

/** Asks before the one thing BilldCAM ever downloads. */
function GetRemover({ canDownload, trace }: { canDownload: boolean; trace: TraceState }) {
  return (
    <div className="modal-back">
      <div className="modal wide" role="dialog" aria-modal="true" aria-labelledby="remover-title" onKeyDown={(e) => e.key === 'Escape' && trace.stopCleaning()}>
        <div id="remover-title" className="strong">
          Get the background remover
        </div>
        <p>BiRefNet lite, {MB(CUTOUT_FILE.bytes)} MB, downloaded once from GitHub. It runs on this computer, and your pictures stay here.</p>
        <p className="muted path">Already have it: {CUTOUT_FILE.name}</p>
        <div className="modal-foot gap">
          <button className="btn" onClick={trace.stopCleaning}>
            Cancel
          </button>
          <button className="btn" autoFocus={!canDownload} onClick={trace.addFile}>
            Choose file…
          </button>
          {canDownload && (
            <button className="btn pri" autoFocus onClick={trace.download}>
              Download
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function TracePanel({ units, trace, cleanUp, cropping, onCropping, brush, onBrush, onOpen, onTrace, onCancel }: Props) {
  const { settings: s, set, result } = trace;
  const palette = result?.palette ?? [];
  const busy = trace.cleaning !== null;
  const [size, setSize] = useState(10);
  const skip = s.skip ?? result?.skipped ?? [];
  return (
    <aside className="panel panel-right" aria-label="Trace picture">
      <div className="cam-head">
        <span className="cam-title">Trace picture</span>
        <button className="btn small" onClick={onOpen}>
          Open…
        </button>
      </div>
      <div className="cam-body">
        <div className="sec-head">
          <span className="trace-name muted" title={trace.name}>
            {trace.name}
          </span>
        </div>
        <div className="form">
          <div className="form-row">
            <span className="form-label">Size</span>
            <LengthField label="Width" mm={trace.width} units={units} accept={above} onValue={(mm) => trace.setWidth(mm)} />
            <span className="muted">×</span>
            <LengthField label="Height" mm={trace.height} units={units} accept={above} onValue={(mm) => trace.setHeight(mm)} />
          </div>
          <div className="form-row">
            <span className="form-label">Area</span>
            <button className={'btn small face-pick' + (cropping ? ' on' : '')} aria-pressed={cropping} onClick={() => onCropping(!cropping)}>
              {cropping ? 'Drag a box…' : 'Crop'}
            </button>
            {trace.cropped && (
              <button className="btn small" onClick={trace.uncrop}>
                Whole picture
              </button>
            )}
          </div>
          <Slider label="Picture" min={0} max={100} value={Math.round(trace.fade * 100)} onChange={(v) => trace.setFade(v / 100)} />
        </div>

        {cleanUp && (
          <>
            <div className="sec-head sec-border">
              <span className="lbl">Clean up</span>
            </div>
            <div className="form">
              <div className="form-row">
                <span className="form-label">Background</span>
                {trace.cutOut ? (
                  <button className="btn small" disabled={busy} onClick={() => (onBrush(null), trace.putBack())}>
                    Put back
                  </button>
                ) : (
                  <button className="btn small" disabled={busy} onClick={trace.removeBackground}>
                    Remove
                  </button>
                )}
              </div>
              {trace.cutOut && (
                <>
                  <div className="form-row">
                    <span className="form-label">Brush</span>
                    {([true, false] as const).map((keep) => {
                      const on = brush?.keep === keep;
                      return (
                        <button key={String(keep)} className={'btn small' + (on ? ' on' : '')} aria-pressed={on} onClick={() => onBrush(on ? null : { keep, size })}>
                          {keep ? 'Keep' : 'Erase'}
                        </button>
                      );
                    })}
                    <button className="btn small" disabled={trace.strokeCount === 0} onClick={trace.undoPaint}>
                      Undo
                    </button>
                  </div>
                  <Slider
                    label="Brush size"
                    min={1}
                    max={40}
                    value={size}
                    onChange={(v) => {
                      setSize(v);
                      if (brush) onBrush({ ...brush, size: v });
                    }}
                  />
                </>
              )}
              <div className="form-row">
                <span className="form-label">Upscale</span>
                {trace.upscaled ? (
                  <button className="btn small" disabled={busy} onClick={trace.dropUpscale}>
                    Undo upscale
                  </button>
                ) : (
                  <button className="btn small" disabled={busy || !trace.canUpscale} title={trace.canUpscale ? undefined : 'Already large enough'} onClick={trace.upscale}>
                    Upscale
                  </button>
                )}
                <span className="muted" data-testid="trace-pixels">
                  {trace.pixels[0]} × {trace.pixels[1]} px
                </span>
              </div>
              {trace.cleaning && trace.cleaning.step !== 'ask' && <Working cleaning={trace.cleaning} onStop={trace.stopCleaning} />}
              {trace.cleaning?.step === 'ask' && <GetRemover canDownload={trace.cleaning.canDownload} trace={trace} />}
            </div>
          </>
        )}

        <div className="sec-head sec-border">
          <span className="lbl">Trace</span>
        </div>
        <div className="form">
          <Seg label="Trace mode" value={s.mode} options={trace.cutOut || result?.hasClear || s.mode === 'silhouette' ? [...MODES, ['silhouette', 'Silhouette'] as const] : MODES} onChange={(mode) => set({ mode })} />
          {s.mode === 'silhouette' ? null : s.mode === 'colours' ? (
            <>
              <Slider
                label="Colours"
                min={2}
                max={16}
                value={s.colours ?? Math.max(2, palette.length)}
                onChange={(colours) => set({ colours, skip: null })}
                auto={{ on: s.colours === null, onAuto: () => set({ colours: null, skip: null }) }}
              />
              <div className="trace-palette" role="group" aria-label="Colours to trace">
                {palette.map((c, i) => {
                  const on = !skip.includes(i);
                  const clear = i === result?.clearColour;
                  const css = clear ? undefined : `rgb(${c.rgb.join(',')})`;
                  return (
                    <button
                      key={i}
                      className={'trace-swatch' + (on ? ' on' : '') + (clear ? ' clear' : '')}
                      style={{ background: css }}
                      aria-label={clear ? 'Clear part' : `Colour ${i + 1}`}
                      aria-pressed={on}
                      title={`${(c.share * 100).toFixed(c.share < 0.1 ? 1 : 0)}%`}
                      onClick={() => set({ skip: on ? [...skip, i] : skip.filter((k) => k !== i) })}
                    />
                  );
                })}
              </div>
              <Check label="Trace as one shape" on={s.together} onChange={(together) => set({ together })} />
            </>
          ) : (
            <>
              <Slider
                label="Threshold"
                min={1}
                max={254}
                value={Math.round(s.threshold ?? result?.threshold ?? 128)}
                onChange={(threshold) => set({ threshold })}
                auto={{ on: s.threshold === null, onAuto: () => set({ threshold: null }) }}
              />
              <Check label="Remove shadows" on={s.evenLight} onChange={(evenLight) => set({ evenLight, threshold: null })} />
              <Check label="Invert" on={s.invert} onChange={(invert) => set({ invert })} />
            </>
          )}
        </div>

        <div className="sec-head sec-border">
          <span className="lbl">Fit</span>
        </div>
        <div className="form">
          <Slider label="Smooth" min={0} max={100} value={s.smooth} onChange={(smooth) => set({ smooth })} />
          <Slider label="Corners" min={0} max={100} value={s.corners} onChange={(corners) => set({ corners })} />
          <Slider label="Specks" min={0} max={50} value={s.specks} onChange={(specks) => set({ specks })} />
          <Check label="Square up lines" on={s.square} onChange={(square) => set({ square })} />
        </div>
      </div>
      <div className="cam-foot">
        <span className="muted grow" data-testid="trace-count">
          {trace.busy || !result ? 'Tracing…' : `${trace.shapeCount} shape${trace.shapeCount === 1 ? '' : 's'}, ${trace.nodeCount} node${trace.nodeCount === 1 ? '' : 's'}`}
        </span>
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn pri" disabled={trace.busy || trace.shapeCount === 0} onClick={onTrace}>
          Trace
        </button>
      </div>
    </aside>
  );
}
