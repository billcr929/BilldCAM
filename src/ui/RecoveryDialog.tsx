import { recoveryPath } from '../core/recovery';
import type { LeftCopy } from './autosave';
import { baseName } from './platform';

interface Props {
  copies: readonly LeftCopy[];
  onOpen(copy: LeftCopy): void;
  onDiscard(copy: LeftCopy): void;
  onClose(): void;
}

const nameOf = (copy: LeftCopy) => {
  const path = recoveryPath(copy.text);
  if (path === undefined) return 'Damaged copy';
  return path ? baseName(path) : 'Untitled.billd';
};

/** Work left behind by a crash or a close without saving, offered at start. */
export function RecoveryDialog({ copies, onOpen, onDiscard, onClose }: Props) {
  return (
    <div className="modal-back">
      <div className="modal wide" role="dialog" aria-modal="true" aria-labelledby="recovery-title">
        <div id="recovery-title" className="strong">
          Unsaved work
        </div>
        <ul className="recovery-list">
          {copies.map((c, i) => (
            <li key={c.id} className="recovery-row">
              <div className="tp-text">
                <div className="tp-name" title={recoveryPath(c.text) ?? undefined}>
                  {nameOf(c)}
                </div>
                <div className="tp-sub">{new Date(c.modified).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</div>
              </div>
              <button className="btn" onClick={() => onDiscard(c)}>
                Delete
              </button>
              <button className="btn pri" autoFocus={i === 0} onClick={() => onOpen(c)}>
                Open
              </button>
            </li>
          ))}
        </ul>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}
