// The boxes only 3D toolpaths have: which model, how much of the stock, and
// how the finishing lines run.

import type { BilldDocument, ReliefCut, Tool, Toolpath } from '../core/model';
import type { ToolpathPatch } from '../core/camCommands';
import { parseNumber } from '../core/units';
import { NumField, OptLength, Seg } from './fields';

export function CarveSettings({ doc, tp, tool, stepover, patch }: { doc: BilldDocument; tp: Toolpath; tool: Tool | undefined; stepover: number | undefined; patch(p: ToolpathPatch): void }) {
  const c = tp.carve!;
  const u = doc.units;
  const set = (p: Partial<ReliefCut>) => patch({ carve: { ...c, ...p } });
  const reliefs = doc.reliefs ?? [];
  // The ridge the ball leaves between two lines on flat ground.
  const ball = tool?.type === 'ball' ? tool.diameter : tool?.type === 'taperball' ? tool.tip! : null;
  const ridge = ball && stepover ? ball / 2 - Math.sqrt((ball / 2) ** 2 - ((stepover * ball) / 2) ** 2) : null;
  return (
    <>
      <div className="form-row one">
        <span className="form-label">Model</span>
        <select className="fld grow" aria-label="3D model" value={c.relief} onChange={(e) => set({ relief: e.target.value })}>
          {!reliefs.some((r) => r.id === c.relief) && <option value={c.relief}>None</option>}
          {reliefs.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <span className="form-label">Area</span>
        <Seg
          label="Carving area"
          value={c.area}
          options={[
            ['outline', 'Model outline'],
            ['box', 'Rectangle'],
          ]}
          onChange={(area) => set({ area })}
        />
      </div>
      {tp.op === 'relief3dRough' ? (
        <div className="form-row">
          <span className="form-label">Leave</span>
          <OptLength label="Material to leave" mm={c.leave} units={u} zero onValue={(leave) => set({ leave: leave ?? 0 })} />
          <span className="muted">{u}</span>
        </div>
      ) : (
        <>
          <div className="form-row">
            <span className="form-label">Line angle</span>
            <NumField
              label="Line angle"
              value={String(c.angle ?? 0)}
              read={(t) => {
                const v = parseNumber(t.replace('°', ''));
                return v !== null && Math.abs(v) <= 360 ? v : null;
              }}
              onValue={(angle) => set({ angle })}
            />
            <span className="muted">°</span>
          </div>
          <label className="form-row check">
            <input type="checkbox" checked={c.cross === true} onChange={(e) => set({ cross: e.target.checked || undefined })} />
            <span>Second pass crosswise</span>
          </label>
          {ridge !== null && (
            <div className="form-row">
              <span className="form-label">Ridges</span>
              <span className="muted" data-testid="ridge">
                {u === 'in' ? `${(ridge / 25.4).toFixed(4)}"` : `${ridge.toFixed(3)} mm`} high
              </span>
            </div>
          )}
        </>
      )}
    </>
  );
}
