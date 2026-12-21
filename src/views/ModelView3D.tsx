// The 3D view. Same model as the 2D view; it only draws it.
// Orbit: left drag. Pan: middle or right drag. Zoom: mouse wheel.
// Z is up, like the machine.

import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BilldDocument } from '../core/model';
import { curvePolyline, visibleCurves } from '../core/sketchQuery';
import { MM_PER_INCH } from '../core/units';
import { theme } from '../ui/theme';

export type ViewPreset = 'top' | 'front' | 'iso';

export interface View3DHandle {
  home(): void;
  setView(preset: ViewPreset): void;
}

interface Props {
  doc: BilldDocument;
  ref?: Ref<View3DHandle>;
}

interface Scene {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  grid: THREE.Group;
  sketch: THREE.Group;
  render(): void;
}

// The empty job's working area: 12" x 12" from the origin, matching the 2D home view.
const AREA = 12 * MM_PER_INCH;
const TARGET = new THREE.Vector3(AREA / 2, AREA / 2, 0);

export function placeCamera(camera: THREE.PerspectiveCamera, controls: OrbitControls, preset: ViewPreset) {
  const d = AREA * 2.6;
  const dir =
    preset === 'top' ? new THREE.Vector3(0, -0.0001, 1) : preset === 'front' ? new THREE.Vector3(0, -1, 0.0001) : new THREE.Vector3(-0.7, -1, 0.75);
  camera.position.copy(TARGET).addScaledVector(dir.normalize(), d);
  controls.target.copy(TARGET);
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

function disposeGroup(group: THREE.Group) {
  group.traverse((o) => {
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
  const lo = -AREA / 2;
  const hi = AREA * 1.5;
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
  group.add(axes([a, 0, 0.01], theme.axisX), axes([0, a, 0.01], theme.axisY), axes([0, 0, a], theme.axisZ));
  return group;
}

export function ModelView3D({ doc, ref }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<Scene | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setClearColor(theme.canvas);
    renderer.domElement.style.display = 'block';
    renderer.domElement.setAttribute('aria-label', '3D model view');
    renderer.domElement.dataset.testid = 'view-3d';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c2cc, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(-300, -500, 800);
    scene.add(sun);

    const camera = new THREE.PerspectiveCamera(35, 1, 1, 100000);
    camera.up.set(0, 0, 1);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    controls.zoomToCursor = true;
    controls.screenSpacePanning = true;

    const s: Scene = {
      renderer,
      scene,
      camera,
      controls,
      grid: new THREE.Group(),
      sketch: new THREE.Group(),
      render: () => renderer.render(scene, camera),
    };
    sceneRef.current = s;
    placeCamera(camera, controls, 'iso');
    controls.addEventListener('change', s.render);

    const resize = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w === 0 || h === 0) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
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

  // Redraw from the model whenever it changes.
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    s.scene.remove(s.grid, s.sketch);
    disposeGroup(s.grid);
    disposeGroup(s.sketch);
    s.grid = buildGrid(doc.units);
    s.sketch = buildSketch(doc);
    s.scene.add(s.grid, s.sketch);
    // Stage 4 adds the solid built from the model's features here.
    s.render();
  }, [doc]);

  useImperativeHandle(
    ref,
    () => ({
      home: () => {
        const s = sceneRef.current;
        if (s) placeCamera(s.camera, s.controls, 'iso');
      },
      setView: (preset) => {
        const s = sceneRef.current;
        if (s) placeCamera(s.camera, s.controls, preset);
      },
    }),
    [],
  );

  return (
    <div
      ref={hostRef}
      style={{ width: '100%', height: '100%', overflow: 'hidden' }}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}
