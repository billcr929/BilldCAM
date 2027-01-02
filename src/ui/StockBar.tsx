// The bar over the stock setup screen, where the toolbar otherwise is: the
// job's stocks, and which view the setup is seen in.

import type { Board } from '../core/model';
import { Icon } from './icons';
import { ViewSwitch, type ViewMode } from './Toolbar';

interface Props {
  /** Every stock of the job, the one being set up included; empty in a job with just the one. */
  stocks: readonly Board[];
  /** The one being set up, and its name as typed so far. */
  open: string | null;
  openName: string | null;
  onOpen(id: string): void;
  /** Set up one more; null when there can't be more. */
  onAdd: (() => void) | null;
  view: ViewMode;
  onView(view: ViewMode): void;
}

export function StockBar({ stocks, open, openName, onOpen, onAdd, view, onView }: Props) {
  return (
    <div className="toolbar stock-bar">
      <h1>Stock setup</h1>
      <div className="stock-tabs" role="tablist" aria-label="Stock">
        {stocks.map((s) => (
          <button key={s.id} className={'stock-tab' + (s.id === open ? ' on' : '')} role="tab" aria-selected={s.id === open} onClick={() => s.id !== open && onOpen(s.id)}>
            {s.id === open ? openName ?? s.name : s.name}
          </button>
        ))}
      </div>
      {onAdd && (
        <button className="ib" aria-label="Add stock" title="Add stock" onClick={onAdd}>
          <Icon name="plus" />
        </button>
      )}
      <div className="grow" />
      <ViewSwitch view={view} onView={onView} />
    </div>
  );
}
