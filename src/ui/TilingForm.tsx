// Stock setup for a board longer than the machine: which way it slides, how far
// the machine reaches, and how the board is lined up again.

import type { Stock, Tiling } from '../core/model';
import type { TileLayout } from '../cam/tiles';
import { formatLength, type Units } from '../core/units';
import { LengthField, Seg, above, notBelow } from './fields';
import { loadTravel } from './library';

/** Pins a job starts with, mm. The two sides differ, so a board turned end for end doesn't fit. */
const DEFAULT_PINS = {
  in: { diameter: 6.35, end: 12.7, near: 6.35, far: 12.7, into: 6.35 },
  mm: { diameter: 6, end: 12, near: 6, far: 12, into: 6 },
};

export function TilingForm({ draft, units, onDraft }: { draft: Stock; units: Units; onDraft(s: Stock): void }) {
  const t = draft.tiling;
  const put = (tiling: Tiling | null) => {
    const { tiling: _old, ...rest } = draft;
    void _old;
    onDraft(tiling ? { ...rest, tiling } : rest);
  };
  const pins = t?.pins;
  const alongX = t?.axis === 'x';
  const pin = (label: string, k: keyof typeof DEFAULT_PINS.in, zero = false) =>
    t && pins && (
      <div className="form-row sub">
        <span className="form-label">{label}</span>
        <LengthField label={label} mm={pins[k]} units={units} accept={zero ? notBelow : above} onValue={(v) => put({ ...t, pins: { ...pins, [k]: v } })} />
      </div>
    );
  return (
    <div className="stock-sides">
      <div className="form-row">
        <Seg
          label="Tiling"
          value={t?.axis ?? 'off'}
          options={[
            ['off', 'Off'],
            ['x', 'Along X'],
            ['y', 'Along Y'],
          ]}
          onChange={(v) => put(v === 'off' ? null : { ...t, axis: v, reach: loadTravel(v) ?? NaN })}
        />
      </div>
      {t && (
        <>
          <div className="form-row">
            <span className="form-label">Machine travel</span>
            <LengthField label="Machine travel" mm={t.reach} units={units} accept={above} onValue={(v) => put({ ...t, reach: v })} />
          </div>
          <div className="form-row">
            <span className="form-label">Align by</span>
            <Seg
              label="Align tiles by"
              value={pins ? 'pins' : 'measure'}
              options={[
                ['measure', 'Measure'],
                ['pins', 'Pins'],
              ]}
              onChange={(v) => {
                const { pins: _old, ...rest } = t;
                void _old;
                put(v === 'pins' ? { ...rest, pins: pins ?? DEFAULT_PINS[units] } : rest);
              }}
            />
          </div>
          {pin('Pin diameter', 'diameter')}
          {pin('From end', 'end')}
          {pin(alongX ? 'From front' : 'From left', 'near')}
          {pin(alongX ? 'From back' : 'From right', 'far')}
          {pin('Into table', 'into', true)}
        </>
      )}
    </div>
  );
}

/** What the CAM panel says about the tiles under the stock size. */
export function tileLines(tiles: TileLayout, units: Units): string[] {
  if (tiles.count === 1) return ['1 tile'];
  const way = tiles.axis === 'x' ? (tiles.dir > 0 ? 'left' : 'right') : tiles.dir > 0 ? 'to the front' : 'to the back';
  return [`${tiles.count} tiles · slide ${formatLength(tiles.step, units)} ${way}`, ...(tiles.pins ? [`Pins up to ${formatLength(tiles.pins.length, units)} long`, `Pin holes: ${tiles.pins.tool.name}`] : [])];
}
