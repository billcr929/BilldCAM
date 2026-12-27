// Number boxes for the panels. They show the value in the job's units and only
// send a change when what was typed can be read (on Enter or leaving the box).
// Every box takes an equation with the user's variables: wall * 2. A box that
// is `linked` keeps the equation and follows it; the others keep the number.

import { createContext, useContext, useState } from 'react';
import { readBox, withUnits, type BoxKind, type BoxValue, type NameLookup } from '../core/expr';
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
 * What is typed in a length box that isn't sent until OK: a length or an
 * equation. It follows the job's units, and a length that was put in the box
 * stays exact until it is retyped, though the box shows it rounded.
 */
export function useLengthText(units: Units, start: string | { mm: number }, lookup: NameLookup) {
  const [held, setHeld] = useState<{ text: string; mm?: number; units: Units }>(() =>
    typeof start === 'string' ? { text: start, units } : { text: formatLength(start.mm, units, false), mm: start.mm, units },
  );
  let now = held;
  if (held.units !== units) {
    const was = held.mm ?? readBox(held.text, 'length', held.units, lookup);
    const mm = typeof was === 'number' ? was : typeof was === 'string' || was.expr ? null : was.value;
    // An equation keeps its names, with the old units written out.
    now = mm === null ? { text: withUnits(held.text, 'length', held.units, lookup), units } : { text: formatLength(mm, units, false), mm, units };
    setHeld(now);
  }
  return {
    text: now.text,
    /** Set while the box holds a length nobody retyped. */
    mm: now.mm,
    /** The length, or why it can't be read. */
    read: (now.mm !== undefined ? { value: now.mm } : readBox(now.text, 'length', units, lookup)) as BoxValue | string,
    setText: (text: string) => setHeld({ text, units }),
    setMm: (mm: number) => setHeld({ text: formatLength(mm, units, false), mm, units }),
  };
}

/** Why what is typed can't be used, or null. Nothing typed yet is not wrong. */
export function whyNot(text: string, read: BoxValue | string, accept?: Accept): string | null {
  if (!text.trim()) return null;
  if (typeof read === 'string') return read;
  const v = accept?.(read.value);
  return typeof v === 'string' ? v : null;
}

/** An error about several boxes, for the one it names: 'Tip width must be…'. */
export const errorFor = (label: string, error: string | null | undefined) => (error?.startsWith(label) ? error : undefined);

/** Turns a box red, for any box in the app; the reason shows when you point at it. */
export const redBox = (why: string | null | undefined) => (why ? { 'aria-invalid': true, title: why } : {});

/**
 * For boxes that are read on Enter or on leaving them: a box whose `text` was
 * refused stays red, with the text still in it, until the text changes.
 */
export function useRefused(text: string): [string | null, (why: string | null) => void] {
  const [held, setHeld] = useState<{ text: string; why: string } | null>(null);
  return [held?.text === text ? held.why : null, (why) => setHeld(why === null ? null : { text, why })];
}

/** The first red box in the panel or dialog that `el` is in. */
export const redBoxNear = (el: Element | null) => el?.closest('dialog, [role="dialog"], aside, [role="group"]')?.querySelector<HTMLInputElement>('input[aria-invalid="true"]') ?? null;

/**
 * Before an OK or Save button takes a click: with a red box in its panel, go to
 * that box instead. What it would save is not the number that shows.
 */
export function stopAtRedBox(e: MouseEvent) {
  const button = e.target instanceof Element ? e.target.closest('button.pri, button[data-saves]') : null;
  const box = redBoxNear(button);
  if (!box) return;
  e.preventDefault();
  e.stopPropagation();
  box.focus();
  box.select();
}

/** Enter took what is in the box: give the keys back to the drawing, so the next one picks a tool. */
export function backToDrawing(box: HTMLElement) {
  box.blur();
  document.querySelector<HTMLElement>('[data-testid="view-2d"]')?.focus();
}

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
  /** Why the value in use is no good itself, such as an equation whose name is gone. */
  wrong?: string;
}

/** What a box does with a number. Text or false back means it can't be used, and the box turns red. */
type Send<V> = (v: V, expr?: string) => string | boolean | null | void;

/** `optional` boxes may be left empty, which sends undefined. */
function Box(props: BoxProps & { optional?: boolean; placeholder?: string; grow?: boolean; onValue: Send<number | undefined> }) {
  const { label, value, kind, linked, optional } = props;
  const names = useContext(BoxNamesContext);
  const expr = linked ? props.expr : undefined;
  const shown = expr ?? value;
  const [text, setText] = useBoxText(shown);
  const [refused, setRefused] = useRefused(text);
  const commit = (leaving = false) => {
    const t = text.trim();
    if (t === shown) return;
    const refuse = (why: string) => {
      setRefused(why);
      // Enter has said so already.
      if (!leaving || why !== refused) names.onError(`${label}: ${why}`);
    };
    if (!t) {
      setText(shown);
      if (optional) props.onValue(undefined);
      return;
    }
    // Units of the box itself may be typed too: 40%, 30°.
    const read = readBox(kind === 'number' ? t.replace(/[%°]$/, '') : t, kind, names.units, names.lookup);
    if (typeof read === 'string') return refuse(read);
    const v = props.accept ? props.accept(read.value) : read.value;
    if (typeof v === 'string') return refuse(v);
    const no = props.onValue(v, linked ? read.expr : undefined);
    // Whoever refused it has said why.
    if (typeof no === 'string' || no === false) return setRefused(no || 'Can’t be used');
    // Back to the value in use; the one just taken comes back as the new value.
    setText(shown);
  };
  return (
    <input
      className={'fld ' + (props.grow ? 'grow' : 'num') + (props.wide ? ' wide' : '') + (expr ? ' expr' : '')}
      aria-label={label}
      value={text}
      placeholder={props.placeholder}
      disabled={props.disabled}
      title={expr ? `${expr} = ${value}` : undefined}
      {...redBox(refused ?? (text === shown ? props.wrong : null))}
      onChange={(e) => setText(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={() => commit(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setText(shown);
      }}
    />
  );
}

export function NumField(props: BoxProps & { onValue: Send<number> }) {
  return <Box {...props} onValue={(v, expr) => (v === undefined ? null : props.onValue(v, expr))} />;
}

/** A length box; empty while the length is NaN (not entered yet). */
export function LengthField(props: {
  label: string;
  mm: number;
  units: Units;
  onValue: Send<number>;
  linked?: boolean;
  expr?: string;
  accept?: Accept;
  wrong?: string;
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
export function OptField(props: BoxProps & { placeholder?: string; grow?: boolean; onValue: Send<number | undefined> }) {
  return <Box {...props} optional />;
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
  wrong?: string;
  onValue: Send<number | undefined>;
}) {
  const { mm, units, zero, placeholder, ...rest } = props;
  const grey = typeof placeholder === 'number' ? formatLength(placeholder, units, false) : placeholder;
  return <OptField {...rest} placeholder={grey} kind="length" value={mm === undefined ? '' : formatLength(mm, units, false)} accept={zero ? notBelow : above} />;
}

export function OptPercent(props: { label: string; value: number | undefined; placeholder?: number; linked?: boolean; expr?: string; onValue: Send<number | undefined> }) {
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
  /** Leave out pass depth (the toolpath editor shows it under Multiple depths). */
  noStepdown?: boolean;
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
      {!props.noStepdown && <div className="form-row">
        <span className={cls('stepdown')}>Pass depth</span>
        <OptLength label="Pass depth" mm={v.stepdown} placeholder={d.stepdown} units={u} {...box('stepdown')} />
        <span className="muted">{u === 'in' ? 'in' : 'mm'}</span>
      </div>}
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
