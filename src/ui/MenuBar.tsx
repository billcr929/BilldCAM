import { useRef, useState, type ReactNode } from 'react';
import type { Units } from '../core/units';
import { useDismiss } from './useDismiss';

export interface MenuItem {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  checked?: boolean;
  onSelect?: () => void;
  separator?: boolean;
  /** The menu stays open after a click. */
  stay?: boolean;
}

/** A drop-down, or a button that does one thing. */
export type Menu = { label: string; items: MenuItem[]; onSelect?: undefined } | { label: string; items?: undefined; onSelect(): void };

interface Props {
  menus: Menu[];
  fileName: string;
  dirty: boolean;
  units: Units;
  /** Shown beside the file name. */
  sign?: ReactNode;
  onUnits(units: Units): void;
}

export function MenuBar({ menus, fileName, dirty, units, sign, onUnits }: Props) {
  const [open, setOpen] = useState<number | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useDismiss(open !== null, barRef, () => setOpen(null));

  return (
    <div className="menubar" ref={barRef}>
      <div className="brand">
        Billd<span>CAM</span>
      </div>
      <div className="menus" role="menubar">
        {menus.map((m, i) => (
          <div key={m.label} className="menu-wrap">
            <button
              className={'menu-btn' + (open === i ? ' open' : '')}
              role="menuitem"
              aria-haspopup={m.items ? 'menu' : 'dialog'}
              aria-expanded={m.items && open === i}
              onClick={() => {
                setOpen(m.items && open !== i ? i : null);
                m.onSelect?.();
              }}
              onMouseEnter={() => open !== null && setOpen(i)}
            >
              {m.label}
            </button>
            {m.items && open === i && (
              <div className="menu" role="menu">
                {m.items.map((it, j) =>
                  it.separator ? (
                    <div key={j} className="menu-sep" role="separator" />
                  ) : (
                    <button
                      key={j}
                      className="menu-item"
                      role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                      aria-checked={it.checked}
                      disabled={it.disabled}
                      onClick={() => {
                        if (!it.stay) setOpen(null);
                        it.onSelect?.();
                      }}
                    >
                      <span className="check" aria-hidden="true">{it.checked ? '✓' : ''}</span>
                      <span className="label">{it.label}</span>
                      <span className="shortcut">{it.shortcut}</span>
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="grow" />
      {sign}
      <div className="file-name">
        {fileName}
        {dirty ? ' •' : ''}
      </div>
      <div className="seg-group" role="group" aria-label="Units">
        <button className={'seg' + (units === 'in' ? ' on' : '')} aria-pressed={units === 'in'} onClick={() => onUnits('in')}>
          in
        </button>
        <button className={'seg' + (units === 'mm' ? ' on' : '')} aria-pressed={units === 'mm'} onClick={() => onUnits('mm')}>
          mm
        </button>
      </div>
    </div>
  );
}
