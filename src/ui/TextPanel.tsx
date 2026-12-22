// The text panel: what it says, its font, size and place. The letters show in
// the drawing as they are typed, a click there places them, and OK adds them.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { TextSpec } from '../core/model';
import { parseNumber, type Units } from '../core/units';
import { LengthField, NumField, Seg } from './fields';
import { addFontFile, families, listFonts, openFont, pickStyle, type FontEntry, type FontName, type OpenFont } from './fonts';
import { Icon } from './icons';
import { AnchorGrid } from './AnchorGrid';
import { textCommand, type SetText, type TextDraft } from './textDraft';

interface Props {
  units: Units;
  draft: TextDraft;
  onChange(patch: Partial<TextSpec>): void;
  onPreview(cmd: SetText | null): void;
  onOK(cmd: SetText): void;
  onCancel(): void;
}

/** Tried in order for the very first text. */
const FIRST_FONTS = ['Arial', 'Segoe UI', 'Helvetica', 'DejaVu Sans'];

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TextPanel({ units, draft, onChange: set, onPreview, onOK, onCancel }: Props) {
  const { spec } = draft;
  const [fonts, setFonts] = useState<readonly FontEntry[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  /** The font being used, and the name it was opened by. */
  const [open, setOpen] = useState<{ name: FontName; got: OpenFont | null; error?: string } | null>(null);

  useEffect(() => {
    let live = true;
    listFonts().then(
      (list) => live && setFonts(list),
      (e: unknown) => {
        if (!live) return;
        setFonts([]);
        setListError(message(e));
      },
    );
    return () => {
      live = false;
    };
  }, []);

  // The very first text has no font yet.
  useEffect(() => {
    if (!fonts?.length || spec.font.family) return;
    const all = families(fonts);
    const first = FIRST_FONTS.map((n) => all.find((f) => f.family === n)).find((f) => f) ?? all[0]!;
    set({ font: pickStyle(fonts, first.family, 'Regular') });
  }, [fonts, spec.font.family]);

  const { family, style } = spec.font;
  useEffect(() => {
    if (!fonts || !family) return;
    let live = true;
    const name = { family, style };
    openFont(fonts, name).then(
      (got) => live && setOpen({ name, got }),
      (e: unknown) => live && setOpen({ name, got: null, error: message(e) }),
    );
    return () => {
      live = false;
    };
  }, [fonts, family, style]);
  const current = open && open.name.family === family && open.name.style === style ? open : null;

  const made = useMemo(() => {
    if (!current?.got || !spec.text.trim()) return null;
    return textCommand(draft, current.got.font);
  }, [draft, current]);
  const cmd = made && typeof made !== 'string' ? made.cmd : null;
  // While the next font opens, the letters stay as they were.
  const loading = !fonts || (!!family && !current);
  useEffect(() => {
    if (!loading) onPreview(cmd);
  }, [cmd, loading, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);

  const error =
    listError ??
    current?.error ??
    (current && !current.got ? `${family} ${style} is not on this computer` : null) ??
    (typeof made === 'string' ? made : made?.missing.length ? `The font has no ${made.missing.join(' ')}` : null);

  const styles = current?.got?.styles ?? [];
  const angle = String(Math.round(spec.angle * 1000) / 1000);
  return (
    <aside className="panel panel-right" aria-label="Text">
      <div className="cam-head">
        <span className="cam-title">Text</span>
      </div>
      <div
        className="stock-panel"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.defaultPrevented) onCancel();
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target instanceof HTMLTextAreaElement && cmd && !loading) onOK(cmd);
        }}
      >
        <div className="form form-top">
          <textarea className="fld text-box" aria-label="Text" rows={3} autoFocus spellCheck={false} value={spec.text} onChange={(e) => set({ text: e.target.value })} />
        </div>

        <div className="sec-head">
          <span className="lbl">Font</span>
        </div>
        <div className="form">
          <FontPicker
            fonts={fonts}
            family={family}
            onPick={(f) => fonts && set({ font: pickStyle(fonts, f, style) })}
            onAdded={(added) => {
              const keys = new Set(added.map((f) => JSON.stringify([f.family, f.style])));
              setFonts((all) => [...added, ...(all ?? []).filter((f) => !keys.has(JSON.stringify([f.family, f.style])))]);
              setListError(null);
              set({ font: pickStyle(added, added[0]!.family, style) });
            }}
            onError={setListError}
          />
          <div className="form-row one">
            <span className="form-label">Style</span>
            <select className="fld grow" aria-label="Style" disabled={styles.length === 0} value={style} onChange={(e) => set({ font: { family, style: e.target.value } })}>
              {!styles.includes(style) && <option value={style}>{style}</option>}
              {styles.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="sec-head">
          <span className="lbl">Size</span>
        </div>
        <div className="form">
          <div className="form-row">
            <span className="form-label wide">Letter height</span>
            <LengthField label="Letter height" mm={spec.height} units={units} onValue={(v) => v > 0 && set({ height: v })} />
          </div>
          <div className="form-row">
            <span className="form-label wide">Letter spacing</span>
            <LengthField label="Letter spacing" mm={spec.letterSpacing} units={units} onValue={(v) => set({ letterSpacing: v })} />
          </div>
          <div className="form-row">
            <span className="form-label wide">Line spacing</span>
            <NumField label="Line spacing" value={String(Math.round(spec.lineSpacing * 100))} read={percent} onValue={(v) => set({ lineSpacing: v })} />
            <span className="muted">%</span>
          </div>
          <div className="form-row">
            <Seg
              label="Align"
              value={spec.align}
              options={[
                ['left', 'Left'],
                ['center', 'Centre'],
                ['right', 'Right'],
              ]}
              onChange={(align) => set({ align })}
            />
          </div>
        </div>

        <div className="sec-head">
          <span className="lbl">Position</span>
        </div>
        <div className="form">
          <div className="form-row">
            <AnchorGrid label="Position from" fx={spec.anchor.fx} fy={spec.anchor.fy} onPick={(fx, fy) => set({ anchor: { fx, fy } })} />
            <div className="form-col">
              <div className="form-row">
                <span className="form-label short">X</span>
                <LengthField label="Text X" mm={spec.at.x} units={units} onValue={(x) => set({ at: { ...spec.at, x } })} />
              </div>
              <div className="form-row">
                <span className="form-label short">Y</span>
                <LengthField label="Text Y" mm={spec.at.y} units={units} onValue={(y) => set({ at: { ...spec.at, y } })} />
              </div>
            </div>
          </div>
          <div className="form-row">
            <span className="form-label">Angle</span>
            <NumField label="Text angle" value={angle} read={(t) => parseNumber(t.replace('°', ''))} onValue={(v) => set({ angle: v })} />
            <span className="muted">°</span>
          </div>
        </div>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <div className="cam-foot">
          <span className="grow" />
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn pri" disabled={!cmd || loading} onClick={() => cmd && onOK(cmd)}>
            OK
          </button>
        </div>
      </div>
    </aside>
  );
}

const percent = (t: string) => {
  const n = parseNumber(t.replace('%', ''));
  return n !== null && n >= 10 && n <= 1000 ? n / 100 : null;
};

/** The font list: closed it is a button; open it has a search box and every family in its own letters. */
function FontPicker(props: { fonts: readonly FontEntry[] | null; family: string; onPick(family: string): void; onAdded(fonts: FontEntry[]): void; onError(message: string | null): void }) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const picked = useRef<HTMLButtonElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const all = useMemo(() => families(props.fonts ?? []), [props.fonts]);
  const shown = useMemo(() => all.filter((f) => f.family.toLowerCase().includes(find.trim().toLowerCase())), [all, find]);
  useEffect(() => {
    if (open) picked.current?.scrollIntoView({ block: 'center' });
  }, [open]);

  const close = () => {
    setOpen(false);
    setFind('');
    button.current?.focus();
  };
  const pick = (family: string) => {
    props.onError(null);
    props.onPick(family);
    close();
  };
  const add = async (file: File) => {
    try {
      const fonts = await addFontFile(file);
      setOpen(false);
      props.onAdded(fonts);
    } catch (e) {
      props.onError(message(e));
    }
  };
  const mine = all.find((f) => f.family === props.family);
  return (
    <>
      <div className="form-row one">
        <button
          ref={button}
          className="fld grow font-button"
          aria-label="Font"
          aria-expanded={open}
          style={mine && { fontFamily: JSON.stringify(mine.css) }}
          onClick={() => setOpen(!open)}
        >
          {props.family || (props.fonts ? 'No font' : '…')}
        </button>
        <button className="btn small icon" aria-label="Open font file" title="Open font file" onClick={() => input.current?.click()}>
          <Icon name="plus" width={2} />
        </button>
        <input
          ref={input}
          type="file"
          hidden
          accept=".ttf,.otf,.ttc"
          data-testid="font-file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void add(f);
          }}
        />
      </div>
      {open && (
        <div
          className="font-drop"
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            close();
          }}
        >
          <input
            className="fld"
            aria-label="Find font"
            placeholder="Find"
            autoFocus
            value={find}
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || !shown[0]) return;
              // Picking moves to the font button, which this same key press would open again.
              e.preventDefault();
              pick(shown[0].family);
            }}
          />
          <div className="font-list" role="listbox" aria-label="Fonts">
            {shown.map((f) => (
              <button
                key={f.family}
                ref={f.family === props.family ? picked : undefined}
                role="option"
                aria-selected={f.family === props.family}
                className={'font-row' + (f.family === props.family ? ' on' : '')}
                title={f.family}
                style={{ fontFamily: JSON.stringify(f.css) }}
                onClick={() => pick(f.family)}
              >
                {f.family}
              </button>
            ))}
            {props.fonts && shown.length === 0 && <div className="empty">No fonts</div>}
          </div>
        </div>
      )}
    </>
  );
}
