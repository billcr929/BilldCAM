// Stock setup for a side of a part: which side, and how it lies on the machine.

import type { SideSize } from '../core/model';
import { Seg } from './fields';

export function SideFields({ size, part, onSize }: { size: SideSize; /** The part's name. */ part: string | null; onSize(s: SideSize): void }) {
  return (
    <>
      <div className="form-row">
        <span className="form-label">Part</span>
        <span className="grow">{part ?? '—'}</span>
      </div>
      <div className="form-row">
        <span className="form-label">Along</span>
        <Seg
          label="Along"
          value={size.turned ? 'y' : 'x'}
          options={[
            ['x', 'X'],
            ['y', 'Y'],
          ]}
          onChange={(v) => onSize({ ...size, turned: v === 'y' })}
        />
      </div>
    </>
  );
}
