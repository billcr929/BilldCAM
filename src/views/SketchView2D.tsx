// The 2D view. It only draws the model and (from stage 3) sends commands.
// Pan: middle or right mouse drag, or Space + left drag. Zoom: mouse wheel.

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { BilldDocument } from '../core/model';
import { formatLength } from '../core/units';
import { chooseGrid, homeCamera, pan, screenToWorld, worldToScreen, zoomAt, type Camera2D, type Size } from './camera2d';
import { theme } from '../ui/theme';

export interface ViewHandle {
  home(): void;
}

interface Props {
  doc: BilldDocument;
  ref?: Ref<ViewHandle>;
}

export function SketchView2D({ doc, ref }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [cam, setCam] = useState<Camera2D | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const spaceDown = useRef(false);

  // Track the canvas size.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // First real size: start at the home view.
  useEffect(() => {
    if (!cam && size.width > 0 && size.height > 0) setCam(homeCamera(size, doc.units));
  }, [cam, size, doc.units]);

  const home = useCallback(() => {
    if (size.width > 0) setCam(homeCamera(size, doc.units));
  }, [size, doc.units]);
  useImperativeHandle(ref, () => ({ home }), [home]);

  // Space held = pan with the left button.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement)) spaceDown.current = true;
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceDown.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  // Wheel zoom needs a non-passive listener so the page does not scroll.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const factor = Math.pow(1.0015, -e.deltaY);
      setCam((c) => (c ? zoomAt(c, { width: r.width, height: r.height }, e.clientX - r.left, e.clientY - r.top, factor) : c));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Draw.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || !cam || size.width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(size.width * dpr);
    el.height = Math.round(size.height * dpr);
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawScene(ctx, cam, size, doc);
  }, [cam, size, doc]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const panButton = e.button === 1 || e.button === 2 || (e.button === 0 && spaceDown.current);
    if (!panButton) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    drag.current = { x: e.clientX, y: e.clientY };
    setCam((c) => (c ? pan(c, dx, dy) : c));
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drag.current) e.currentTarget.releasePointerCapture(e.pointerId);
    drag.current = null;
  };

  return (
    <canvas
      ref={canvasRef}
      data-testid="view-2d"
      aria-label="2D sketch view"
      style={{ display: 'block', width: '100%', height: '100%', background: theme.canvas, touchAction: 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}

function drawScene(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, doc: BilldDocument) {
  const { width, height } = size;
  ctx.fillStyle = theme.canvas;
  ctx.fillRect(0, 0, width, height);

  const [x0, y1] = screenToWorld(cam, size, 0, 0);
  const [x1, y0] = screenToWorld(cam, size, width, height);
  const grid = chooseGrid(cam.scale, doc.units);

  const lines = (step: number, color: string) => {
    ctx.beginPath();
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
      const sx = Math.round(worldToScreen(cam, size, x, 0)[0]) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, height);
    }
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
      const sy = Math.round(worldToScreen(cam, size, 0, y)[1]) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(width, sy);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
  };
  lines(grid.minor, theme.gridMinor);
  lines(grid.major, theme.gridMajor);

  // Origin axes: X red, Y green, as in the approved screens.
  const [ox, oy] = worldToScreen(cam, size, 0, 0);
  const axis = 40;
  ctx.lineWidth = 2;
  ctx.strokeStyle = theme.axisX;
  ctx.beginPath();
  ctx.moveTo(ox, oy);
  ctx.lineTo(ox + axis, oy);
  ctx.stroke();
  ctx.strokeStyle = theme.axisY;
  ctx.beginPath();
  ctx.moveTo(ox, oy);
  ctx.lineTo(ox, oy - axis);
  ctx.stroke();

  // Major grid labels along the bottom and left edges.
  ctx.fillStyle = theme.textMuted;
  ctx.font = `11px ${theme.font}`;
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'center';
  for (let x = Math.ceil(x0 / grid.major) * grid.major; x <= x1; x += grid.major) {
    const sx = worldToScreen(cam, size, x, 0)[0];
    if (sx > 30 && sx < width - 20) ctx.fillText(formatLength(x, doc.units, false), sx, height - 4);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let y = Math.ceil(y0 / grid.major) * grid.major; y <= y1; y += grid.major) {
    const sy = worldToScreen(cam, size, 0, y)[1];
    if (sy > 12 && sy < height - 24) ctx.fillText(formatLength(y, doc.units, false), 4, sy);
  }

  // Stage 3 draws sketch entities here, layer by layer, skipping hidden layers.
}
