// Number boxes for the panels. They show the value in the job's units and only
// send a change when what was typed can be read (on Enter or leaving the box).
// Every box takes an equation with the user's variables: wall * 2. A box that
// is `linked` keeps the equation and follows it; the others keep the number.

import { createContext, useContext, useEffect, useState } from 'react';
import { readBox, type BoxKind, type NameLookup } from '../core/expr';
import type { Exprs } from '../core/model';
import { formatLength, fromMm, type Units } from '../core/units';

/** What boxes need to read an equation, given once around the panels. */
export interface BoxNames {
  readonly units: Units;
  readonly lookup: NameLookup;
  onError(message: string): void;
}
export const BoxNamesContext = createContext<BoxNames>({ units: 'in', lookup: () => undefined, onError: () => {} });

/** Turns a value that was read into the one to keep, or says why it doesn't fit. */
export type Accept = (v: number) => number | string;

export const above: Accept = (v) => (v > 0 ? v : 'Must be more than zero');
export const notBelow: Accept = (v) => (v >= 0 ? v : 'Can’t be less than zero');
export const whole =
  (min: number, max: number): Accept =>
  (v) =>
    Number.isInteger(v) && v >= min && v <= max ? v : `Must be a whole number, ${min} to ${max}`;
export const between =
  (min: number, max: number): Accept =>
  (v) =>
    v > min && v < max ? v : `Must be between ${min} and ${max}`;
const percent: Accept = (v) => (v >= 5 && v <= 90 ? v / 100 : 'Must be 5% to 90%');

interface BoxProps {
  label: string;
  /** The number, as shown when there is no equation. */
  value: string;
  kind: BoxKind;
  /** Keeps equations. `expr` is the one it has now. */
  linked?: boolean;
  expr?: string;
  accept?: Accept;
  disabled?: boolean;
  wide?: boolean;
}

/** `optional` boxes may be left empty, which sends undefined. When `onValue` returns false the change was refused, and the box goes back. */
function Box(props: BoxProps & { optional?: boolean; placeholder?: string; grow?: boolean; onValue(v: number | undefined, expr?: string): boolean | void }) {
  const { label, value, kind, linked, optional } = props;
  const names = useContext(BoxNamesContext);
  const expr = linked ? props.expr : undefined;
  const shown = expr ?? value;
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const refuse = (why: string) => {
    setText(shown);
    names.onError(`${label}: ${why}`);
  };
  const commit = () => {
    const t = text.trim();
    if (t === shown) return;
    if (!t) return optional ? props.onValue(undefined) : setText(shown);
    // Units of the box itself may be typed too: 40%, 30°.
    const read = readBox(kind === 'number' ? t.replace(/[%°]$/, '') : t, kind, names.units, names.lookup);
    if (typeof read === 'string') return refuse(read);
    const v = props.accept ? props.accept(read.value) : read.value;
    if (typeof v === 'string') return refuse(v);
    // A box that doesn't follow the equation shows the number it gave.
    if (read.expr && !linked) setText(shown);
    if (props.onValue(v, linked ? read.expr : undefined) === false) setText(shown);
  };
  return (
    <input
      className={'fld ' + (props.grow ? 'grow' : 'num') + (props.wide ? ' wide' : '') + (expr ? ' expr' : '')}
      aria-label={label}
      value={text}
      placeholder={props.placeholder}
      disabled={props.disabled}
      title={expr ? `${expr} = ${value}` : undefined}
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

export function NumField(props: BoxProps & { onValue(v: number, expr?: string): void }) {
  return <Box {...props} onValue={(v, expr) => v !== undefined && props.onValue(v, expr)} />;
}

/** A length box; empty while the length is NaN (not entered yet). */
export function LengthField(props: {
  label: string;
  mm: number;
  units: Units;
  onValue(mm: number, expr?: string): void;
  linked?: boolean;
  expr?: string;
  accept?: Accept;
  disabled?: boolean;
}) {
  const { mm, units, ...rest } = props;
  return <NumField {...rest} kind="length" value={Number.isFinite(mm) ? formatLength(mm, units, false) : ''} />;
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
export function OptField(props: BoxProps & { placeholder?: string; grow?: boolean; onValue(v: number | undefined, expr?: string): void }) {
  return <Box {...props} optional />;
}

/** A plain text box that sends on Enter or leaving it. */
export function TextField(props: { label: string; value: string; onValue(v: string): void }) {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  const commit = () => (text.trim() && text !== props.value ? props.onValue(text.trim()) : setText(props.value));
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

/** Length box that may be empty; `zero` allows 0. */
export function OptLength(props: {
  label: string;
  mm: number | undefined;
  units: Units;
  /** What is used while the box is empty, shown in grey. */
  placeholder?: number | string;
  zero?: boolean;
  grow?: boolean;
  linked?: boolean;
  expr?: string;
  onValue(mm: number | undefined, expr?: string): void;
}) {
  const { mm, units, zero, placeholder, ...rest } = props;
  const grey = typeof placeholder === 'number' ? formatLength(placeholder, units, false) : placeholder;
  return <OptField {...rest} placeholder={grey} kind="length" value={mm === undefined ? '' : formatLength(mm, units, false)} accept={zero ? notBelow : above} />;
}

export function OptPercent(props: { label: string; value: number | undefined; placeholder?: number; linked?: boolean; expr?: string; onValue(v: number | undefined, expr?: string): void }) {
  const shown = (x: number | undefined) => (x === undefined ? '' : String(Math.round(x * 100)));
  return <OptField {...props} placeholder={shown(props.placeholder)} kind="number" value={shown(props.value)} accept={percent} />;
}

type CutKey = 'rpm' | 'feed' | 'plunge' | 'stepdown' | 'stepover';
type Cut = Partial<Record<CutKey, number>>;

/**
 * Spindle, feed, plunge, pass depth and stepover, then chip load. On a toolpath the boxes
 * show the bit's numbers; clearing one goes back to the bit's.
 */
export function CutFields(props: {
  units: Units;
  value: Cut;
  /** What an empty box falls back to, shown in grey. */
  fallback?: Cut;
  /** Marks numbers a toolpath sets itself (not the bit's). */
  changed?(k: CutKey): boolean;
  flutes: number;
  pocket: boolean;
  onChange(k: CutKey, v: number | undefined, expr?: string): void;
  /** Keeps equations: the ones there are now, by box. Without it, boxes keep the number an equation gives. */
  exprs?: Exprs;
  /** Leave out the chip load row (the toolpath editor shows it under Advanced). */
  noChip?: boolean;
}) {
  const { units: u, value: v } = props;
  const per = u === 'in' ? 'in/min' : 'mm/min';
  const cls = (key: CutKey) => 'form-label' + (props.changed?.(key) ? ' changed' : '');
  const rate = (x: number | undefined) => (x === undefined ? '' : u === 'in' ? fromMm(x, u).toFixed(1) : x.toFixed(0));
  const box = (k: CutKey) => ({ linked: !!props.exprs, expr: props.exprs?.[k], onValue: (x: number | undefined, expr?: string) => props.onChange(k, x, expr) });
  const d = props.fallback ?? {};
  const turns = (x: number | undefined) => (x === undefined ? '' : String(Math.round(x)));
  const rpm = v.rpm ?? d.rpm;
  const feed = v.feed ?? d.feed;
  return (
    <>
      <div className="form-row">
        <span className={cls('rpm')}>Spindle</span>
        <OptField label="Spindle speed" value={turns(v.rpm)} placeholder={turns(d.rpm)} kind="number" accept={above} {...box('rpm')} />
        <span className="muted">rpm</span>
      </div>
      <div className="form-row">
        <span className={cls('feed')}>Feed</span>
        <OptField label="Feed rate" value={rate(v.feed)} placeholder={rate(d.feed)} kind="rate" accept={above} {...box('feed')} />
        <span className="muted">{per}</span>
      </div>
      <div className="form-row">
        <span className={cls('plunge')}>Plunge</span>
        <OptField label="Plunge rate" value={rate(v.plunge)} placeholder={rate(d.plunge)} kind="rate" accept={above} {...box('plunge')} />
        <span className="muted">{per}</span>
      </div>
      <div className="form-row">
        <span className={cls('stepdown')}>Pass depth</span>
        <OptLength label="Pass depth" mm={v.stepdown} placeholder={d.stepdown} units={u} {...box('stepdown')} />
        <span className="muted">{u === 'in' ? 'in' : 'mm'}</span>
      </div>
      {props.pocket && (
        <div className="form-row">
            <span className={cls('stepover')}>Stepover</span>
            <OptPercent label="Stepover" value={v.stepover} placeholder={d.stepover} {...box('stepover')} />
            <span className="muted">% of diameter</span>
        </div>
      )}
      {!props.noChip && <ChipLoad units={u} rpm={rpm} feed={feed} flutes={props.flutes} label="Chip load" onFeed={(x) => props.onChange('feed', x)} />}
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
        kind="length"
        accept={(c) => (c > 0 && rpm ? c * rpm * props.flutes : 'Must be more than zero')}
        onValue={(x) => x !== undefined && props.onFeed(x)}
      />
      <span className="muted">{u === 'in' ? 'in' : 'mm'}/tooth</span>
    </div>
  );
}
