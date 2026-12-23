import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Units } from '../core/units';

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

export interface Menu {
  label: string;
  items: MenuItem[];
}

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

  useEffect(() => {
    if (open === null) return;
    const close = (e: MouseEvent) => {
      if (!barRef.current?.contains(e.target as Node)) setOpen(null);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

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
              aria-haspopup="menu"
              aria-expanded={open === i}
              onClick={() => setOpen(open === i ? null : i)}
              onMouseEnter={() => open !== null && setOpen(i)}
            >
              {m.label}
            </button>
            {open === i && (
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
