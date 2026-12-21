// Number boxes for the CAM panels: they show the value in the job's units and
// only send a change when what was typed reads as a number (on Enter or leaving
// the box). Anything else goes back to the last good value.

import { useEffect, useState } from 'react';
import { formatLength, parseLength, parseNumber, type Units } from '../core/units';

interface FieldProps {
  label: string;
  /** Shown when the box has nothing typed in it. */
  value: string;
  read(text: string): number | null;
  onValue(v: number): void;
  wide?: boolean;
  disabled?: boolean;
}

export function NumField({ label, value, read, onValue, wide, disabled }: FieldProps) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const v = read(text);
    if (v === null || !Number.isFinite(v)) setText(value);
    else if (text !== value) onValue(v);
  };
  return (
    <input
      className={'fld num' + (wide ? ' wide' : '')}
      aria-label={label}
      value={text}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setText(value);
      }}
    />
  );
}

export function LengthField(props: { label: string; mm: number; units: Units; onValue(mm: number): void; disabled?: boolean }) {
  return <NumField label={props.label} value={formatLength(props.mm, props.units, false)} read={(t) => parseLength(t, props.units)} onValue={props.onValue} disabled={props.disabled} />;
}

export function Seg<T extends string>(props: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange(v: T): void }) {
  return (
    <div className="seg-group" role="group" aria-label={props.label}>
      {props.options.map(([v, text]) => (
        <button key={v} className={'seg' + (props.value === v ? ' on' : '')} aria-pressed={props.value === v} onClick={() => props.onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

type CutKey = 'rpm' | 'feed' | 'plunge' | 'stepdown' | 'stepover';

/**
 * Spindle, feed, plunge, pass depth and (pockets) stepover. Empty boxes stay
 * empty: BilldCAM never fills in cutting numbers for the user.
 */
export function CutFields(props: {
  units: Units;
  value: Partial<Record<CutKey, number>>;
  changed?(k: CutKey): boolean;
  pocket: boolean;
  onChange(k: CutKey, v: number): void;
  /** Prefix for the box labels, so several bits can share a panel. */
  prefix?: string;
}) {
  const { units: u, value: v } = props;
  const k = u === 'in' ? 25.4 : 1;
  const per = u === 'in' ? 'in/min' : 'mm/min';
  const lab = (t: string) => (props.prefix ? `${props.prefix} ${t.toLowerCase()}` : t);
  const cls = (key: CutKey) => 'form-label' + (props.changed?.(key) ? ' changed' : '');
  const pos = (x: number | null) => (x !== null && x > 0 ? x : null);
  return (
    <>
      <div className="form-row">
        <span className={cls('rpm')}>Spindle</span>
        <NumField label={lab('Spindle speed')} value={v.rpm === undefined ? '' : String(Math.round(v.rpm))} read={(t) => pos(parseNumber(t))} onValue={(x) => props.onChange('rpm', x)} />
        <span className="muted">rpm</span>
      </div>
      <div className="form-row">
        <span className={cls('feed')}>Feed</span>
        <NumField label={lab('Feed rate')} value={v.feed === undefined ? '' : u === 'in' ? (v.feed / k).toFixed(1) : v.feed.toFixed(0)} read={(t) => pos(parseNumber(t)) && parseNumber(t)! * k} onValue={(x) => props.onChange('feed', x)} />
        <span className="muted">{per}</span>
      </div>
      <div className="form-row">
        <span className={cls('plunge')}>Plunge</span>
        <NumField label={lab('Plunge rate')} value={v.plunge === undefined ? '' : u === 'in' ? (v.plunge / k).toFixed(1) : v.plunge.toFixed(0)} read={(t) => pos(parseNumber(t)) && parseNumber(t)! * k} onValue={(x) => props.onChange('plunge', x)} />
        <span className="muted">{per}</span>
      </div>
      <div className="form-row">
        <span className={cls('stepdown')}>Pass depth</span>
        <NumField label={lab('Pass depth')} value={v.stepdown === undefined ? '' : formatLength(v.stepdown, u, false)} read={(t) => pos(parseLength(t, u))} onValue={(x) => props.onChange('stepdown', x)} />
        {props.pocket && (
          <>
            <span className={cls('stepover')}>Stepover</span>
            <NumField label={lab('Stepover')} value={v.stepover === undefined ? '' : String(Math.round(v.stepover * 100))} read={(t) => { const n = parseNumber(t.replace('%', '')); return n !== null && n >= 5 && n <= 90 ? n / 100 : null; }} onValue={(x) => props.onChange('stepover', x)} />
            <span className="muted">%</span>
          </>
        )}
      </div>
    </>
  );
}
