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

/** Feeds: inches or millimetres per minute in, mm/min stored. */
export function FeedField(props: { label: string; mmPerMin: number; units: Units; onValue(mmPerMin: number): void }) {
  const k = props.units === 'in' ? 25.4 : 1;
  const shown = props.units === 'in' ? (props.mmPerMin / k).toFixed(1) : props.mmPerMin.toFixed(0);
  return <NumField label={props.label} value={shown} read={(t) => (parseNumber(t) ?? NaN) * k} onValue={props.onValue} />;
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
