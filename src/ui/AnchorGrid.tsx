type Part = 0 | 0.5 | 1;

/** Which point of a box: a corner, the middle of a side, or the centre. 0 to 1 across and up. */
const PARTS: readonly Part[] = [0, 0.5, 1];
const SPOTS = [...PARTS].reverse().flatMap((fy) => PARTS.map((fx) => ({ fx, fy })));

export function spotName({ fx, fy }: { fx: number; fy: number }): string {
  const v = fy === 1 ? 'Back' : fy === 0 ? 'Front' : '';
  const h = fx === 0 ? 'left' : fx === 1 ? 'right' : '';
  if (!v && !h) return 'Centre';
  if (!v) return h === 'left' ? 'Left middle' : 'Right middle';
  if (!h) return `${v} middle`;
  return `${v} ${h}`;
}

export function AnchorGrid(props: { label: string; fx?: number; fy?: number; onPick(fx: Part, fy: Part): void }) {
  return (
    <div className="anchor-grid" role="group" aria-label={props.label}>
      {SPOTS.map((s) => {
        const on = props.fx === s.fx && props.fy === s.fy;
        return <button key={`${s.fx},${s.fy}`} className={'anchor' + (on ? ' on' : '')} aria-pressed={on} aria-label={spotName(s)} title={spotName(s)} onClick={() => props.onPick(s.fx, s.fy)} />;
      })}
    </div>
  );
}
