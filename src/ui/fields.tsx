// Number boxes for the CAM panels: they show the value in the job's units and
// only send a change when what was typed reads as a number (on Enter or leaving
// the box). Anything else goes back to the last good value.

import { useState } from 'react';
import { formatLength, parseLength, parseNumber, type Units } from '../core/units';

/**
 * What is typed in a box that shows `value`. Whenever the value changes, the
 * box shows it at once, never what was there before.
 */
export function useBoxText(value: string): [string, (text: string) => void] {
  const [held, setHeld] = useState({ text: value, value });
  let now = held;
  if (held.value !== value) {
    now = { text: value, value };
    setHeld(now);
  }
  return [now.text, (text) => setHeld({ text, value })];
}

/**
 * What is typed in a length box that isn't sent until OK. It follows the job's
 * units, and a length that was put in the box stays exact until it is retyped,
 * though the box shows it rounded.
 */
export function useLengthText(units: Units, start: string | { mm: number }) {
  const [held, setHeld] = useState<{ text: string; mm?: number; units: Units }>(() =>
    typeof start === 'string' ? { text: start, units } : { text: formatLength(start.mm, units, false), mm: start.mm, units },
  );
  let now = held;
  if (held.units !== units) {
    const mm = held.mm ?? parseLength(held.text, held.units);
    now = mm === null ? { text: held.text, units } : { text: formatLength(mm, units, false), mm, units };
    setHeld(now);
  }
  return {
    text: now.text,
    /** Null when it doesn't read as a length. */
    mm: now.mm ?? parseLength(now.text, units),
    setText: (text: string) => setHeld({ text, units }),
    setMm: (mm: number) => setHeld({ text: formatLength(mm, units, false), mm, units }),
  };
}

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
  const [text, setText] = useBoxText(value);
  const commit = () => {
    const v = read(text);
    // Back to the number in use; if this one is taken, it comes back as the new value.
    setText(value);
    if (v !== null && Number.isFinite(v) && text !== value) onValue(v);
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

/**
 * A box that may be left empty. Empty means "not set" (onValue(undefined)),
 * and `placeholder` shows what is used instead.
 */
export function OptField(props: {
  label: string;
  value: string;
  placeholder?: string;
  read(text: string): number | null;
  onValue(v: number | undefined): void;
  disabled?: boolean;
  wide?: boolean;
}) {
  const [text, setText] = useBoxText(props.value);
  const commit = () => {
    if (text === props.value) return;
    // Back to the number in use; if this one is taken, it comes back as the new value.
    setText(props.value);
    if (!text.trim()) return props.onValue(undefined);
    const v = props.read(text);
    if (v !== null && Number.isFinite(v)) props.onValue(v);
  };
  return (
    <input
      className={'fld num' + (props.wide ? ' wide' : '')}
      aria-label={props.label}
      value={text}
      placeholder={props.placeholder}
      disabled={props.disabled}
      onChange={(e) => setText(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setText(props.value);
      }}
    />
  );
}

/** A plain text box that sends on Enter or leaving it. */
export function TextField(props: { label: string; value: string; onValue(v: string): void }) {
  const [text, setText] = useBoxText(props.value);
  const commit = () => {
    setText(props.value);
    if (text.trim() && text !== props.value) props.onValue(text.trim());
  };
  return (
    <input
      className="fld grow"
      aria-label={props.label}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setText(props.value);
      }}
    />
  );
}

const pos = (x: number | null) => (x !== null && x > 0 ? x : null);
const percent = (t: string) => {
  const n = parseNumber(t.replace('%', ''));
  return n !== null && n >= 5 && n <= 90 ? n / 100 : null;
};

/** Length box that may be empty; `zero` allows 0. */
export function OptLength(props: { label: string; mm: number | undefined; units: Units; placeholder?: number; zero?: boolean; onValue(mm: number | undefined): void }) {
  const u = props.units;
  return (
    <OptField
      label={props.label}
      value={props.mm === undefined ? '' : formatLength(props.mm, u, false)}
      placeholder={props.placeholder === undefined ? undefined : formatLength(props.placeholder, u, false)}
      read={(t) => {
        const v = parseLength(t, u);
        return v !== null && (v > 0 || (props.zero && v === 0)) ? v : null;
      }}
      onValue={props.onValue}
    />
  );
}

export function OptPercent(props: { label: string; value: number | undefined; onValue(v: number | undefined): void }) {
  return <OptField label={props.label} value={props.value === undefined ? '' : String(Math.round(props.value * 100))} read={percent} onValue={props.onValue} />;
}

type CutKey = 'rpm' | 'feed' | 'plunge' | 'stepdown' | 'stepover';
type Cut = Partial<Record<CutKey, number>>;

/**
 * Spindle, feed, plunge, pass depth and stepover, then chip load. Empty boxes
 * stay empty: BilldCAM never fills in cutting numbers. On a toolpath the boxes
 * show the bit's numbers; clearing one goes back to the bit's.
 */
export function CutFields(props: {
  units: Units;
  value: Cut;
  /** Marks numbers a toolpath sets itself (not the bit's). */
  changed?(k: CutKey): boolean;
  flutes: number;
  pocket: boolean;
  onChange(k: CutKey, v: number | undefined): void;
  /** Prefix for the box labels, so several bits can share a panel. */
  prefix?: string;
  /** Leave out the chip load row (the toolpath editor shows it under Advanced). */
  noChip?: boolean;
}) {
  const { units: u, value: v } = props;
  const k = u === 'in' ? 25.4 : 1;
  const per = u === 'in' ? 'in/min' : 'mm/min';
  const lab = (t: string) => (props.prefix ? `${props.prefix} ${t.toLowerCase()}` : t);
  const cls = (key: CutKey) => 'form-label' + (props.changed?.(key) ? ' changed' : '');
  const rate = (x: number | undefined) => (x === undefined ? '' : u === 'in' ? (x / k).toFixed(1) : x.toFixed(0));
  const readRate = (t: string) => (pos(parseNumber(t)) === null ? null : parseNumber(t)! * k);
  const rpm = v.rpm;
  const feed = v.feed;
  return (
    <>
      <div className="form-row">
        <span className={cls('rpm')}>Spindle</span>
        <OptField label={lab('Spindle speed')} value={v.rpm === undefined ? '' : String(Math.round(v.rpm))} read={(t) => pos(parseNumber(t))} onValue={(x) => props.onChange('rpm', x)} />
        <span className="muted">rpm</span>
      </div>
      <div className="form-row">
        <span className={cls('feed')}>Feed</span>
        <OptField label={lab('Feed rate')} value={rate(v.feed)} read={readRate} onValue={(x) => props.onChange('feed', x)} />
        <span className="muted">{per}</span>
      </div>
      <div className="form-row">
        <span className={cls('plunge')}>Plunge</span>
        <OptField label={lab('Plunge rate')} value={rate(v.plunge)} read={readRate} onValue={(x) => props.onChange('plunge', x)} />
        <span className="muted">{per}</span>
      </div>
      <div className="form-row">
        <span className={cls('stepdown')}>Pass depth</span>
        <OptField
          label={lab('Pass depth')}
          value={v.stepdown === undefined ? '' : formatLength(v.stepdown, u, false)}
          read={(t) => pos(parseLength(t, u))}
          onValue={(x) => props.onChange('stepdown', x)}
        />
        <span className="muted">{u === 'in' ? 'in' : 'mm'}</span>
      </div>
      {props.pocket && (
        <div className="form-row">
            <span className={cls('stepover')}>Stepover</span>
            <OptField
              label={lab('Stepover')}
              value={v.stepover === undefined ? '' : String(Math.round(v.stepover * 100))}
              read={percent}
              onValue={(x) => props.onChange('stepover', x)}
            />
            <span className="muted">% of diameter</span>
        </div>
      )}
      {!props.noChip && <ChipLoad units={u} rpm={rpm} feed={feed} flutes={props.flutes} label={lab('Chip load')} onFeed={(x) => props.onChange('feed', x)} />}
    </>
  );
}

/** Chip load = feed ÷ (spindle × flutes). Typing one sets the feed. */
export function ChipLoad(props: { units: Units; rpm: number | undefined; feed: number | undefined; flutes: number; label?: string; onFeed(mmPerMin: number): void }) {
  const { units: u, rpm, feed } = props;
  const chip = rpm && feed ? feed / (rpm * props.flutes) : undefined;
  const text = chip === undefined ? '' : u === 'in' ? (chip / 25.4).toFixed(4) : chip.toFixed(3);
  return (
    <div className="form-row">
      <span className="form-label">Chip load</span>
      <OptField
        label={props.label ?? 'Chip load'}
        value={text}
        disabled={!rpm}
        read={(t) => {
          const c = pos(parseNumber(t));
          return c === null || !rpm ? null : c * (u === 'in' ? 25.4 : 1) * rpm * props.flutes;
        }}
        onValue={(x) => x !== undefined && props.onFeed(x)}
      />
      <span className="muted">{u === 'in' ? 'in' : 'mm'}/tooth</span>
    </div>
  );
}
