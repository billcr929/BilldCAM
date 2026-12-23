// The STL import window: what was read, the units the file is in (STL files
// don't say) with the size they give, and which side faces up.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReliefUp } from '../core/model';
import { RELIEF_UPS, lying, notFlat, type ReliefSpec } from '../core/reliefCommands';
import { MM_PER_INCH, formatLength, type Units } from '../core/units';
import { meshBounds, type Mesh } from '../cam/relief/drop';
import { packMesh } from '../cam/relief/stl';
import { shadeMesh } from '../views/reliefImage';
import { Seg } from './fields';

export const UP_NAMES: Record<ReliefUp, string> = { z: 'Top', '-z': 'Bottom', y: 'Back', '-y': 'Front', x: 'Right', '-x': 'Left' };

/** The units a file is most likely in: nobody carves a model smaller than 10 mm across. */
export const likelyUnits = (largest: number): Units => (largest < 10 ? 'in' : 'mm');

interface Props {
  units: Units;
  /** The file's name, without .stl. */
  name: string;
  /** The model as the file has it, in the file's own units. */
  mesh: Mesh;
  notes: readonly string[];
  onCancel(): void;
  onImport(spec: Omit<ReliefSpec, 'x' | 'y'>): void;
}

export function ImportStl(props: Props) {
  const { mesh, notes, units: u } = props;
  const raw = useMemo(() => {
    const b = meshBounds(mesh);
    return [b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ] as const;
  }, [mesh]);
  const [fileUnits, setFileUnits] = useState<Units>(() => likelyUnits(Math.max(...raw)));
  const [up, setUp] = useState<ReliefUp>('z');
  const holder = useRef<HTMLDivElement>(null);
  const k = fileUnits === 'in' ? MM_PER_INCH : 1;
  const natural: [number, number, number] = [raw[0] * k, raw[1] * k, raw[2] * k];
  const size = lying(natural, up).map(notFlat) as [number, number, number];
  const flat = size.some((v) => v < 0.01);
  useEffect(() => {
    const s = lying([raw[0], raw[1], raw[2]], up).map(notFlat) as [number, number, number];
    holder.current?.replaceChildren(...(s.some((v) => v < 1e-5) ? [] : [shadeMesh({ natural: raw, up, size: s }, mesh, 360)]));
  }, [mesh, raw, up]);

  const add = () => {
    const verts = k === 1 ? mesh.verts : mesh.verts.map((v) => v * k);
    props.onImport({ name: props.name, mesh: packMesh({ verts, tris: mesh.tris }), triangles: mesh.tris.length / 3, natural, up, size, angle: 0, depth: 0, visible: true });
  };
  return (
    <div className="modal-back">
      <div className="modal stl-import" role="dialog" aria-modal="true" aria-labelledby="stl-title" onKeyDown={(e) => e.key === 'Escape' && props.onCancel()}>
        <div id="stl-title" className="strong">
          Import {props.name}
        </div>
        <div className="stl-pic" ref={holder} />
        <div className="form">
          <div className="form-row">
            <span className="form-label">File units</span>
            <Seg<Units>
              label="File units"
              value={fileUnits}
              options={[
                ['mm', 'mm'],
                ['in', 'in'],
              ]}
              onChange={(v) => setFileUnits(v)}
            />
          </div>
          <div className="form-row">
            <span className="form-label">Side up</span>
            <select className="fld" aria-label="Side up" value={up} onChange={(e) => setUp(e.target.value as ReliefUp)}>
              {RELIEF_UPS.map((v) => (
                <option key={v} value={v}>
                  {UP_NAMES[v]}
                </option>
              ))}
            </select>
          </div>
          <div className="form-row">
            <span className="form-label">Size</span>
            <span data-testid="stl-size">{size.map((v) => formatLength(v, u)).join(' × ')}</span>
          </div>
          <div className="form-row">
            <span className="form-label">Triangles</span>
            <span>{(mesh.tris.length / 3).toLocaleString('en-US')}</span>
          </div>
          {notes.map((n) => (
            <div key={n} className="muted">
              {n}
            </div>
          ))}
          {flat && <div className="tp-error">This side up, the model is flat</div>}
        </div>
        <div className="modal-foot gap">
          <button className="btn" onClick={props.onCancel}>
            Cancel
          </button>
          <button className="btn pri" autoFocus disabled={flat} onClick={add}>
            Import
          </button>
        </div>
      </div>
    </div>
  );
}
