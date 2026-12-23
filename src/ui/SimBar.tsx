// The simulator's controls: play, pause, scrub, step between toolpaths, speed,
// and a readout of what the machine is doing.

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Playback } from '../cam/playback';
import { formatTime } from '../cam/plan';
import { formatLength, fromMm, type Units } from '../core/units';
import { Icon } from './icons';

export const SPEEDS = [1, 2, 5, 10, 25, 50, 100] as const;

interface Props {
  play: Playback;
  units: Units;
  /** The machine's zero in model coordinates, for the position readout. */
  zero: { readonly x: number; readonly y: number; readonly z: number };
  speed: number;
  onSpeed(speed: number): void;
  /** Above the controls: which face of a two-sided job is shown. */
  children?: ReactNode;
}

export function SimBar({ play, units, zero: start, speed, onSpeed, children }: Props) {
  const time = useSyncExternalStore((f) => play.subscribe(f), () => play.time);
  const [running, setRunning] = useState(true);
  const speedRef = useRef(speed);
  speedRef.current = speed;

  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    let id = requestAnimationFrame(function tick(t) {
      // After a stall (a hidden window), carry on from where it was instead of jumping.
      const dt = Math.min(0.1, Math.max(0, (t - last) / 1000));
      last = t;
      play.seek(play.time + dt * speedRef.current);
      if (play.time >= play.duration) setRunning(false);
      else id = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(id);
  }, [running, play]);

  const toggle = () => {
    if (!running && play.time >= play.duration) play.seek(0);
    setRunning(!running);
  };
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target;
      const typing = el instanceof HTMLSelectElement || el instanceof HTMLButtonElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type !== 'range');
      if (e.key !== ' ' || typing) return;
      e.preventDefault();
      toggleRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Take the keyboard from the Simulate button, or Space would press that instead.
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => bar.current?.focus(), [play]);

  const now = play.now();
  const zero = play.programs[now.program]!.zero ?? start;
  const part = play.parts[now.part];
  const prev = () => {
    // Back to the start of this toolpath, or to the one before when already there.
    const starts = play.parts.map((p) => p.start).filter((s) => s < time - Math.max(0.5, speed * 0.5));
    play.seek(starts.pop() ?? 0);
  };
  const next = () => play.seek(play.parts.find((p) => p.start > time + 1e-6)?.start ?? play.duration);
  const len = (mm: number) => formatLength(mm, units, false);
  const pct = (t: number) => `${(100 * t) / play.duration}%`;
  const hit = play.hits[0];

  // Clicking a button leaves the keyboard with the bar, so Space always plays and pauses.
  const button = (label: string, icon: 'prev' | 'next' | 'play' | 'pause', onClick: () => void) => (
    <button className="ib" aria-label={label} title={label} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );

  return (
    <div ref={bar} tabIndex={-1} className="sim-bar" role="group" aria-label="Simulation">
      {children}
      <div className="sim-row">
        <span className="strong sim-part">{part?.name}</span>
        <span className="muted sim-part">{part?.toolName}</span>
        <span className="grow" />
        <span className="sim-pos" data-testid="sim-position">
          X {len(now.tip[0] - zero.x)}&ensp;Y {len(now.tip[1] - zero.y)}&ensp;Z {len(now.tip[2] - zero.z)}
        </span>
        <span className="sim-pos sim-feed">{now.rapid ? 'Rapid' : `F ${fromMm(now.feed, units).toFixed(units === 'in' ? 1 : 0)}`}</span>
      </div>
      <div className="sim-row">
        {button('Previous toolpath', 'prev', prev)}
        {running ? button('Pause', 'pause', toggle) : button('Play', 'play', toggle)}
        {button('Next toolpath', 'next', next)}
        <div className="sim-track">
          <input
            type="range"
            aria-label="Time"
            aria-valuetext={formatTime(time)}
            min={0}
            max={play.duration}
            step="any"
            value={time}
            onChange={(e) => play.seek(Number(e.target.value))}
          />
          {play.parts.slice(1).map((p, i) => (
            <span key={i} className="sim-mark" style={{ left: pct(p.start) }} />
          ))}
          {play.hits.slice(0, 200).map((h, i) => (
            <span key={`h${i}`} className="sim-mark hit" style={{ left: pct(h.time) }} />
          ))}
        </div>
        <span className="sim-pos" data-testid="sim-time">
          {formatTime(time)} / {formatTime(play.duration)}
        </span>
        <select
          className="fld small"
          aria-label="Speed"
          value={speed}
          onChange={(e) => {
            onSpeed(Number(e.target.value));
            bar.current?.focus();
          }}
        >
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </div>
      {hit && (
        <div className="sim-row sim-hit" role="alert">
          <span>
            Rapid move through wood{play.hits.length > 1 ? ` (${play.hits.length})` : ''}: line {hit.line}, {formatTime(hit.time)}
          </span>
          <button
            className="btn link"
            onClick={() => {
              setRunning(false);
              play.seek(hit.time);
            }}
          >
            Show
          </button>
        </div>
      )}
    </div>
  );
}
