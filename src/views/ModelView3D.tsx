// The 3D view. Same model as the 2D view; it only draws it.
// Orbit: left drag. Pan: middle or right drag. Zoom: mouse wheel.
// Z is up, like the machine.

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BilldDocument } from '../core/model';
import { curvePolyline, visibleCurves } from '../core/sketchQuery';
import { modelBounds, modelFaces, type BuiltModel } from '../core/solid';
import type { Vec } from '../core/geometry';
import { MM_PER_INCH } from '../core/units';
import { theme } from '../ui/theme';
import type { Move } from '../cam/moves';
import type { SimGrid } from '../cam/sim';
import { meshOf, placeMesh } from '../cam/relief/place';
import { meshBounds, type Mesh } from '../cam/relief/drop';
import type { Relief } from '../core/model';
import { Playback } from '../cam/playback';
import { PATH_COLOR, STOCK_COLOR, type SetupMarks } from './camOverlay';
import { spotName } from '../ui/AnchorGrid';
import { SimView, simMesh } from './simView';

/** What CAM adds to the 3D view: the stock block, toolpaths, and a simulated cut. */
export interface Cam3D {
  readonly stock: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number; readonly bottom: number; readonly top: number } | null;
  /** The other boards of the job, outlined fainter. */
  readonly others?: readonly NonNullable<Cam3D['stock']>[];
  readonly paths: readonly { readonly moves: readonly Move[]; readonly on: boolean }[];
  /** When set, the stock being cut (with the bit) or a finished cut is shown in place of the model. */
  readonly sim: Playback | SimGrid | null;
  /** Set while the stock is being set up. */
  readonly setup?: SetupMarks;
}

export interface PlacedRelief {
  readonly relief: Relief;
  readonly top: number;
}

/** `bottom` is the underside as a page turned left to right shows it; `bottomFlipped`, turned front to back. */
export type ViewPreset = 'top' | 'bottom' | 'bottomFlipped' | 'front' | 'iso';
/** Perspective shows depth; orthographic keeps parallel walls parallel (true sizes from the top or front). */
export type Projection = 'perspective' | 'orthographic';

export interface View3DHandle {
  home(): void;
  setView(preset: ViewPreset): void;
}

interface Props {
  doc: BilldDocument;
  /** The solid built from the doc's feature list. */
  model: BuiltModel;
  projection: Projection;
  cam?: Cam3D | null;
  /** The 3D models to show, each with the height of its highest point. */
  reliefs?: readonly PlacedRelief[];
  /** A spot for X/Y zero was clicked. */
  onZero?(fx: 0 | 0.5 | 1, fy: 0 | 0.5 | 1): void;
  /** Drawn over the picture, and again whenever the view turns. `toScreen` takes mm to pixels. */
  overlay?(toScreen: (p: readonly [number, number, number]) => Vec, size: { readonly w: number; readonly h: number }): ReactNode;
  ref?: Ref<View3DHandle>;
}

interface Scene {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  persp: THREE.PerspectiveCamera;
  ortho: THREE.OrthographicCamera;
  controls: OrbitControls;
  grid: THREE.Group;
  sketch: THREE.Group;
  solid: THREE.Group;
  reliefs: THREE.Group;
  cam: THREE.Group;
  /** The sketch's own axes step aside for the ones at the stock's zero. */
  originHidden: boolean;
  render(): void;
}

// The empty job's working area: 12" x 12" with the origin in the middle, matching the 2D home view.
const AREA = 12 * MM_PER_INCH;
const FOV = 35;
/** Half the visible height per unit of distance from the target, for the perspective camera. */
const HALF_PER_DIST = Math.tan(((FOV / 2) * Math.PI) / 180);

/** Fit the orthographic frustum to a view `half` tall (half height) at this aspect ratio. */
function setOrthoSize(c: THREE.OrthographicCamera, half: number, aspect: number) {
  c.top = half;
  c.bottom = -half;
  c.left = -half * aspect;
  c.right = half * aspect;
  c.updateProjectionMatrix();
}

type SceneBounds = NonNullable<ReturnType<typeof modelBounds>>;

/** The box around the built model and the 3D models, or null when there are none. */
function boundsOfAll(model: BuiltModel, meshes: readonly Mesh[]): SceneBounds | null {
  const all = [modelBounds(model), ...meshes.map((m) => {
    const b = meshBounds(m);
    return { min: [b.minX, b.minY, b.minZ], max: [b.maxX, b.maxY, b.maxZ] };
  })].filter((b) => b !== null);
  if (all.length === 0) return null;
  const side = (k: 'min' | 'max') => [0, 1, 2].map((i) => Math[k](...all.map((b) => b[k][i]!))) as [number, number, number];
  return { min: side('min'), max: side('max') };
}

/** What Home shows: the stock on its own while it is set up or simulated, among several, or with no model yet; else the models. */
function sceneBounds(model: BuiltModel, meshes: readonly Mesh[], cam: Cam3D | null | undefined): SceneBounds | null {
  const st = cam?.stock;
  const models = st && (cam.sim || cam.setup || (cam.others?.length ?? 0) > 0) ? null : boundsOfAll(model, meshes);
  return models ?? (st ? { min: [st.minX, st.minY, st.bottom], max: [st.maxX, st.maxY, st.top] } : null);
}

/** Look at the model (or the empty working area) from above, the front, or at an angle. */
export function placeCamera(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, controls: OrbitControls, preset: ViewPreset, b: SceneBounds | null) {
  const target = b ? new THREE.Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2) : new THREE.Vector3(0, 0, 0);
  // Far enough back that the model's widest side fills about two thirds of the view.
  const span = b ? Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) : AREA;
  const d = b ? Math.max(span * 2.4, 60) : AREA * 2.6;
  const dir =
    preset === 'top' ? new THREE.Vector3(0, -0.0001, 1) : preset === 'bottom' ? new THREE.Vector3(0, 0.0001, -1) : preset === 'bottomFlipped' ? new THREE.Vector3(0, -0.0001, -1) : preset === 'front' ? new THREE.Vector3(0, -1, 0.0001) : new THREE.Vector3(-0.7, -1, 0.75);
  camera.position.copy(target).addScaledVector(dir.normalize(), d);
  if (camera instanceof THREE.OrthographicCamera) {
    // Show the same area the perspective camera would at its target.
    camera.zoom = 1;
    setOrthoSize(camera, d * HALF_PER_DIST, (camera.right - camera.left) / (camera.top - camera.bottom) || 1);
  }
  controls.target.copy(target);
  controls.update();
}

/** The sketch, drawn as lines on the Z = 0 plane in each layer's colour. */
function buildSketch(doc: BilldDocument): THREE.Group {
  const group = new THREE.Group();
  const colors = new Map(doc.layers.map((l) => [l.id, l.color]));
  for (const c of visibleCurves(doc)) {
    const pts = curvePolyline(c, 0.02).map((p) => new THREE.Vector3(p[0], p[1], 0.1));
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: colors.get(c.layerId) ?? theme.text }));
    line.renderOrder = 2;
    group.add(line);
  }
  return group;
}

const WOOD = 0xe3cfa8;
const EDGE = 0x6b5a3e;

/**
 * The solid: flat faces triangulated from their outlines, upright walls as
 * strips, and dark lines along the edges so its shape reads clearly.
 */
export function buildSolid(model: BuiltModel): THREE.Group {
  const group = new THREE.Group();
  const faces = modelFaces(model);
  const pos: number[] = [];
  const edges: number[] = [];
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  const v = (p: Vec, z: number) => new THREE.Vector3(p[0], p[1], z);
  const loopEdges = (loop: readonly Vec[], z: number) => {
    loop.forEach((p, i) => {
      const q = loop[(i + 1) % loop.length]!;
      edges.push(p[0], p[1], z, q[0], q[1], z);
    });
  };

  for (const cap of faces.caps) {
    for (const sh of cap.shapes) {
      const contour = sh.outer.map((p) => new THREE.Vector2(p[0], p[1]));
      const holes = sh.holes.map((h) => h.map((p) => new THREE.Vector2(p[0], p[1])));
      const all = [contour, ...holes].flat();
      for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contour, holes) as [number, number, number][]) {
        const [pa, pb, pc] = [all[a]!, all[b]!, all[c]!].map((p) => new THREE.Vector3(p.x, p.y, cap.z)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
        // Face up or down: wind the triangle so its front looks that way.
        const n = new THREE.Vector3().subVectors(pb, pa).cross(new THREE.Vector3().subVectors(pc, pa));
        if (n.z > 0 === cap.up) tri(pa, pb, pc);
        else tri(pa, pc, pb);
      }
      if (cap.edge) for (const loop of [sh.outer, ...sh.holes]) loopEdges(loop, cap.z);
    }
  }
  for (const wall of faces.walls) {
    for (const loop of wall.loops) {
      const n = loop.length;
      loop.forEach((p, i) => {
        const q = loop[(i + 1) % n]!;
        // Outer loops run counter-clockwise, holes clockwise: either way the material is on the left.
        tri(v(p, wall.z0), v(q, wall.z0), v(q, wall.z1));
        tri(v(p, wall.z0), v(q, wall.z1), v(p, wall.z1));
        // An upright edge where the wall turns sharply; smooth curves get none.
        const prev = loop[(i - 1 + n) % n]!;
        const d1 = [p[0] - prev[0], p[1] - prev[1]];
        const d2 = [q[0] - p[0], q[1] - p[1]];
        const cos = (d1[0]! * d2[0]! + d1[1]! * d2[1]!) / (Math.hypot(d1[0]!, d1[1]!) * Math.hypot(d2[0]!, d2[1]!) || 1);
        if (wall.edge && cos < Math.cos((25 * Math.PI) / 180)) edges.push(p[0], p[1], wall.z0, p[0], p[1], wall.z1);
      });
    }
  }
  if (pos.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(
      g,
      new THREE.MeshStandardMaterial({ color: WOOD, roughness: 0.85, metalness: 0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    );
    mesh.name = 'solid';
    group.add(mesh);
  }
  if (edges.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(edges, 3));
    group.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: EDGE })));
  }
  return group;
}

function disposeGroup(group: THREE.Group) {
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
    if (o instanceof THREE.Line) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
}

function buildGrid(units: BilldDocument['units']): THREE.Group {
  const group = new THREE.Group();
  // A finite grid around the working area: minor lines every 1" (10 mm), major every 6" (50 mm).
  const minor = units === 'in' ? MM_PER_INCH : 10;
  const major = units === 'in' ? MM_PER_INCH * 6 : 50;
  const lo = -AREA;
  const hi = AREA;
  const mk = (step: number, color: string) => {
    const pts: number[] = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-6; v += step) {
      pts.push(v, lo, 0, v, hi, 0, lo, v, 0, hi, v, 0);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color }));
  };
  group.add(mk(minor, theme.gridMinor), mk(major, theme.gridMajor));
  const axes = (to: [number, number, number], color: string) => {
    const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(...to)]);
    const line = new THREE.Line(g, new THREE.LineBasicMaterial({ color }));
    line.renderOrder = 1;
    return line;
  };
  const a = MM_PER_INCH * 2;
  const origin = new THREE.Group();
  origin.name = 'origin';
  origin.add(axes([a, 0, 0.01], theme.axisX), axes([0, a, 0.01], theme.axisY), axes([0, 0, a], theme.axisZ));
  group.add(origin);
  return group;
}

/**
 * Swap `from` for `to`, keeping the view: same position, direction and visible size at the target.
 * Perspective size comes from the distance; orthographic size from the frustum and zoom.
 */
export function switchCamera(
  from: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  to: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  target: THREE.Vector3,
  aspect: number,
) {
  const dir = from.position.clone().sub(target);
  const dist = dir.length() || 1;
  const half =
    from instanceof THREE.OrthographicCamera ? (from.top - from.bottom) / 2 / from.zoom : dist * HALF_PER_DIST;
  to.up.copy(from.up);
  if (to instanceof THREE.OrthographicCamera) {
    to.position.copy(from.position);
    to.zoom = 1;
    setOrthoSize(to, half, aspect);
  } else {
    to.position.copy(target).addScaledVector(dir.normalize(), half / HALF_PER_DIST);
    to.aspect = aspect;
    to.updateProjectionMatrix();
  }
  to.lookAt(target);
}

/** The 3D models, flat-shaded so every facet shows as it is. */
function buildReliefs(meshes: readonly Mesh[]): THREE.Group {
  const group = new THREE.Group();
  for (const m of meshes) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.verts, 3));
    g.setIndex(new THREE.BufferAttribute(m.tris, 1));
    // Faces of a messy file may look either way.
    group.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: WOOD, roughness: 0.85, metalness: 0, flatShading: true, side: THREE.DoubleSide })));
  }
  return group;
}

/** How long zero's axes are drawn on a board. */
const axisReach = (s: NonNullable<Cam3D['stock']>) => 0.15 * Math.max(s.maxX - s.minX, s.maxY - s.minY);

/** The stock as an outlined box, toolpath lines, and a finished cut that isn't playing. */
export function buildCam(cam: Cam3D): THREE.Group {
  const group = new THREE.Group();
  const st = cam.stock;
  for (const s of cam.sim ? [] : [...(st ? [st] : []), ...(cam.others ?? [])]) {
    const box = new THREE.BoxGeometry(s.maxX - s.minX, s.maxY - s.minY, s.top - s.bottom);
    box.translate((s.minX + s.maxX) / 2, (s.minY + s.maxY) / 2, (s.bottom + s.top) / 2);
    group.add(new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: STOCK_COLOR, transparent: s !== st, opacity: s === st ? 1 : 0.45 })));
    box.dispose();
  }
  if (cam.setup?.zero && st) {
    const { at, dirs } = cam.setup.zero;
    const reach = axisReach(st);
    [theme.axisX, theme.axisY, theme.axisZ].forEach((color, i) => {
      const from = new THREE.Vector3(...at);
      const to = from.clone().setComponent(i, at[i]! + dirs[i]! * reach);
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([from, to]), new THREE.LineBasicMaterial({ color, depthTest: false }));
      line.renderOrder = 4;
      group.add(line);
    });
  }
  for (const p of cam.paths) {
    const cut: number[] = [];
    const rapid: number[] = [];
    for (let i = 1; i < p.moves.length; i++) {
      const a = p.moves[i - 1]!;
      const b = p.moves[i]!;
      (b.kind === 'rapid' ? rapid : cut).push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
    const seg = (pts: number[], color: string, opacity: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const line = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity }));
      line.renderOrder = 3;
      return line;
    };
    group.add(seg(cut, PATH_COLOR, p.on ? 1 : 0.6));
    if (p.on && !cam.sim) group.add(seg(rapid, theme.axisX, 0.5));
  }
  if (cam.sim && !(cam.sim instanceof Playback)) group.add(cam.sim.under ? twoSidedMesh(cam.sim, cam.sim.under) : simMesh(cam.sim));
  return group;
}

/** A simulated two-sided part: its cut top and bottom, joined round the edge, open where a cut goes through. */
export function twoSidedMesh(g: SimGrid, under: Float32Array): THREE.Mesh {
  const { nx, ny } = g;
  const n = nx * ny;
  const pos = new Float32Array(n * 6);
  const gone = new Uint8Array(n);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      let hi = g.h[k]!;
      let lo = under[k]!;
      if (hi - lo < 0.01) {
        // Nothing left: the two sheets meet here, which closes the walls of the hole.
        gone[k] = 1;
        hi = lo = Math.min(g.top, Math.max(g.bottom, (hi + lo) / 2));
      }
      pos.set([g.x0 + i * g.cell, g.y0 + j * g.cell, hi], k * 3);
      pos.set([g.x0 + i * g.cell, g.y0 + j * g.cell, lo], (n + k) * 3);
    }
  const idx: number[] = [];
  for (let j = 0; j < ny - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      if (gone[a] && gone[a + 1] && gone[a + nx] && gone[a + nx + 1]) continue;
      idx.push(a, a + 1, a + nx + 1, a, a + nx + 1, a + nx);
      idx.push(n + a, n + a + nx + 1, n + a + 1, n + a, n + a + nx, n + a + nx + 1);
    }
  const wall = (a: number, b: number) => idx.push(a, n + a, n + b, a, n + b, b);
  for (let i = 0; i < nx - 1; i++) {
    wall(i, i + 1);
    wall((ny - 1) * nx + i, (ny - 1) * nx + i + 1);
  }
  for (let j = 0; j < ny - 1; j++) {
    wall(j * nx, (j + 1) * nx);
    wall(j * nx + nx - 1, (j + 1) * nx + nx - 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: WOOD, roughness: 0.85, side: THREE.DoubleSide }));
}

/** Redraws only itself as the view turns, not the whole 3D view. */
function Overlay3D({ draw, onRender }: { draw(): ReactNode; onRender: { current: (() => void) | null } }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    onRender.current = () => setTick((n) => n + 1);
    onRender.current();
    return () => {
      onRender.current = null;
    };
  }, [onRender]);
  return draw();
}

export function ModelView3D({ doc, model, projection, cam, reliefs, onZero, overlay, ref }: Props) {
  const onRender = useRef<(() => void) | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<Scene | null>(null);
  const meshes = useMemo(() => (reliefs ?? []).flatMap(({ relief, top }) => {
    const m = relief.visible && meshOf(relief);
    return m ? [placeMesh(relief, m, top)] : [];
  }), [reliefs]);
  const boundsRef = useRef<SceneBounds | null>(null);
  const bounds = useMemo(() => sceneBounds(model, meshes, cam), [model, meshes, cam]);
  boundsRef.current = bounds;
  /** The marks lying over the picture, moved to their points each time it is drawn. */
  const marksRef = useRef<HTMLDivElement>(null);
  /** Whether the camera has been framed on a model yet; the first model built is framed once. */
  const framed = useRef(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setClearColor(theme.canvas);
    renderer.localClippingEnabled = true;
    renderer.domElement.style.display = 'block';
    renderer.domElement.setAttribute('aria-label', '3D model view');
    renderer.domElement.dataset.testid = 'view-3d';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c2cc, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(-300, -500, 800);
    scene.add(sun);

    const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 100000);
    camera.up.set(0, 0, 1);
    const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000);
    ortho.up.set(0, 0, 1);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    controls.zoomToCursor = true;
    controls.screenSpacePanning = true;

    const s: Scene = {
      renderer,
      scene,
      camera,
      persp: camera,
      ortho,
      controls,
      grid: new THREE.Group(),
      sketch: new THREE.Group(),
      solid: new THREE.Group(),
      reliefs: new THREE.Group(),
      cam: new THREE.Group(),
      originHidden: false,
      render: () => {
        // From underneath, the grid would lie over the part.
        s.grid.visible = s.camera.position.z >= 0;
        const origin = s.grid.getObjectByName('origin');
        if (origin) origin.visible = !s.originHidden;
        renderer.render(scene, s.camera);
        onRender.current?.();
        const { clientWidth: w, clientHeight: h } = host;
        for (const el of marksRef.current?.children ?? []) {
          const [x, y, z] = (el as HTMLElement).dataset.at!.split(',').map(Number) as [number, number, number];
          const p = new THREE.Vector3(x, y, z).project(s.camera);
          (el as HTMLElement).style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * h}px)`;
        }
      },
    };
    sceneRef.current = s;
    framed.current = boundsRef.current !== null;
    placeCamera(camera, controls, 'iso', boundsRef.current);
    controls.addEventListener('change', s.render);

    const resize = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w === 0 || h === 0) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      setOrthoSize(ortho, (ortho.top - ortho.bottom) / 2, w / h);
      s.render();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();

    return () => {
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      sceneRef.current = null;
    };
  }, []);

  // Switch between perspective and orthographic, keeping what is on screen.
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    const next = projection === 'orthographic' ? s.ortho : s.persp;
    if (next === s.camera) return;
    switchCamera(s.camera, next, s.controls.target, s.persp.aspect);
    s.camera = next;
    s.controls.object = next;
    s.controls.update();
    s.render();
  }, [projection]);

  // Redraw from the model whenever it changes.
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    s.scene.remove(s.grid, s.sketch, s.solid);
    disposeGroup(s.grid);
    disposeGroup(s.sketch);
    disposeGroup(s.solid);
    s.grid = buildGrid(doc.units);
    s.sketch = buildSketch(doc);
    s.solid = buildSolid(model);
    s.solid.visible = !cam?.sim;
    s.scene.add(s.grid, s.sketch, s.solid);
    if (!framed.current && bounds) {
      framed.current = true;
      placeCamera(s.camera, s.controls, 'iso', bounds);
    }
    s.render();
  }, [doc, model]);

  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    s.scene.remove(s.reliefs);
    disposeGroup(s.reliefs);
    s.reliefs = buildReliefs(meshes);
    s.reliefs.visible = !cam?.sim;
    s.scene.add(s.reliefs);
    if (!framed.current && bounds) {
      framed.current = true;
      placeCamera(s.camera, s.controls, 'iso', bounds);
    }
    s.render();
  }, [meshes]);

  // CAM: stock, toolpaths and the simulated cut.
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    s.scene.remove(s.cam);
    disposeGroup(s.cam);
    s.cam = cam ? buildCam(cam) : new THREE.Group();
    s.originHidden = !!cam?.setup;
    s.solid.visible = !cam?.sim;
    s.reliefs.visible = !cam?.sim;
    s.sketch.visible = !cam?.sim;
    s.scene.add(s.cam);
    // The stock being simulated can be far from what was last looked at.
    if (cam?.sim && bounds) {
      s.camera.updateMatrixWorld();
      const middle = new THREE.Vector3(...([0, 1, 2].map((i) => (bounds.min[i]! + bounds.max[i]!) / 2) as [number, number, number])).project(s.camera);
      if (Math.max(Math.abs(middle.x), Math.abs(middle.y), Math.abs(middle.z)) > 1) placeCamera(s.camera, s.controls, 'iso', bounds);
    }
    s.render();
  }, [cam]);

  // The simulated cut, redrawn as it plays.
  const sim = cam?.sim instanceof Playback ? cam.sim : null;
  useEffect(() => {
    const s = sceneRef.current;
    if (!s || !sim) return;
    const view = new SimView(sim);
    s.scene.add(view.group);
    s.render();
    const stop = sim.subscribe((cut) => {
      view.update(cut);
      s.render();
    });
    return () => {
      stop();
      s.scene.remove(view.group);
      view.dispose();
      s.render();
    };
  }, [sim]);

  useImperativeHandle(
    ref,
    () => ({
      home: () => {
        const s = sceneRef.current;
        if (s) placeCamera(s.camera, s.controls, 'iso', boundsRef.current);
      },
      setView: (preset) => {
        const s = sceneRef.current;
        if (s) placeCamera(s.camera, s.controls, preset, boundsRef.current);
      },
    }),
    [],
  );

  const setup = cam?.setup;
  const zero = setup?.zero;
  const reach = cam?.stock ? axisReach(cam.stock) * 1.15 : 0;
  return (
    <>
      <div
        ref={hostRef}
        style={{ width: '100%', height: '100%', overflow: 'hidden' }}
        onContextMenu={(e) => e.preventDefault()}
      />
      {overlay && (
        <Overlay3D
          onRender={onRender}
          draw={() => {
            const s = sceneRef.current;
            const host = hostRef.current;
            if (!s || !host || host.clientWidth === 0) return null;
            const size = { w: host.clientWidth, h: host.clientHeight };
            return overlay((p) => {
              const v = new THREE.Vector3(...p).project(s.camera);
              return [((v.x + 1) / 2) * size.w, ((1 - v.y) / 2) * size.h];
            }, size);
          }}
        />
      )}
      {setup && (
        <div className="zero-marks" ref={marksRef}>
          {zero &&
            (['X', 'Y', 'Z'] as const).map((name, i) => (
              <span key={name} className="zero-axis" style={{ color: theme[`axis${name}`] }} data-at={zero.at.map((v, k) => (k === i ? v + zero.dirs[i]! * reach : v)).join()}>
                {name}
              </span>
            ))}
          {setup.spots.map((s) => {
            const name = `Zero at ${spotName(s).toLowerCase()}`;
            return <button key={`${s.fx},${s.fy}`} className={'zero-spot' + (s.on ? ' on' : '')} aria-label={name} title={name} aria-pressed={s.on} data-at={s.at.join()} onClick={() => onZero?.(s.fx, s.fy)} />;
          })}
        </div>
      )}
    </>
  );
}
