// The simulator's 3D view. It draws a Playback and nothing from the drawing.
// Orbit: left drag. Pan: middle or right drag. Zoom: mouse wheel.

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Playback } from '../cam/playback';
import type { SimGrid } from '../cam/sim';
import type { StockSides } from '../cam/simStock';
import { MM_PER_INCH, type Units } from '../core/units';
import { theme } from '../ui/theme';
import { SimView, cutMesh } from './simView';

const FOV = 35;
export type SimPreset = 'iso' | 'top' | 'front';
const FROM: Record<SimPreset, [number, number, number]> = { iso: [-0.7, -1, 0.9], top: [0, -0.0001, 1], front: [0, -1, 0.0001] };

interface Props {
  play: Playback | null;
  /** A finished cut, shown when nothing plays. */
  still: SimGrid | null;
  stock: StockSides | null;
  units: Units;
  /** Look from here; a new object looks again. */
  look: { readonly from: SimPreset };
}

interface Scene {
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  scene: THREE.Scene;
  render(): void;
}

/** Lines under the board, 1" (10 mm) apart, and the file's zero with its axes. */
function surroundings(s: StockSides, units: Units): THREE.Group {
  const group = new THREE.Group();
  const step = units === 'in' ? MM_PER_INCH : 10;
  const room = Math.max(4 * step, 0.4 * Math.max(s.maxX - s.minX, s.maxY - s.minY));
  const lo = (v: number) => Math.floor((v - room) / step) * step;
  const hi = (v: number) => Math.ceil((v + room) / step) * step;
  const [x0, x1, y0, y1] = [lo(s.minX), hi(s.maxX), lo(s.minY), hi(s.maxY)];
  const pts: number[] = [];
  const z = s.bottom - 0.05;
  for (let x = x0; x <= x1 + 1e-6; x += step) pts.push(x, y0, z, x, y1, z);
  for (let y = y0; y <= y1 + 1e-6; y += step) pts.push(x0, y, z, x1, y, z);
  const line = (p: number[], color: string, front: boolean) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthTest: !front }));
    if (front) l.renderOrder = 2;
    group.add(l);
  };
  line(pts, theme.gridMajor, false);
  const a = Math.min(MM_PER_INCH, 0.2 * Math.max(s.maxX - s.minX, s.maxY - s.minY));
  line([0, 0, 0, a, 0, 0], theme.axisX, true);
  line([0, 0, 0, 0, a, 0], theme.axisY, true);
  line([0, 0, 0, 0, 0, a], theme.axisZ, true);
  return group;
}

function dispose(group: THREE.Object3D) {
  group.traverse((o) => {
    if (!(o instanceof THREE.LineSegments)) return;
    (o.geometry as THREE.BufferGeometry).dispose();
    (o.material as THREE.Material).dispose();
  });
}

export function SimCanvas({ play, still, stock, units, look }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const ref = useRef<Scene | null>(null);

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setClearColor(theme.canvas);
    renderer.localClippingEnabled = true;
    renderer.domElement.style.display = 'block';
    renderer.domElement.dataset.testid = 'sim-view';
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b0a4, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(-0.5, -0.8, 1.6);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 50_000);
    camera.up.set(0, 0, 1);
    camera.position.set(-300, -400, 350);
    const controls = new OrbitControls(camera, renderer.domElement);
    const render = () => renderer.render(scene, camera);
    controls.addEventListener('change', render);
    ref.current = { camera, controls, scene, render };
    const ro = new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = el;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      render();
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      ref.current = null;
    };
  }, []);

  useEffect(() => {
    const s = ref.current;
    if (!s || !stock) return;
    const group = surroundings(stock, units);
    s.scene.add(group);
    s.render();
    return () => {
      s.scene.remove(group);
      dispose(group);
    };
  }, [stock, units]);

  // Frame the whole board, clear of the controls at the bottom.
  const size = stock && [stock.minX, stock.minY, stock.maxX, stock.maxY, stock.bottom, stock.top].join();
  useEffect(() => {
    const s = ref.current;
    if (!s || !stock) return;
    const target = new THREE.Vector3((stock.minX + stock.maxX) / 2, (stock.minY + stock.maxY) / 2, stock.bottom);
    const radius = Math.hypot(stock.maxX - stock.minX, stock.maxY - stock.minY, stock.top - stock.bottom) / 2;
    const narrow = Math.tan((FOV * Math.PI) / 360) * Math.min(1, s.camera.aspect);
    s.camera.position.copy(target).addScaledVector(new THREE.Vector3(...FROM[look.from]).normalize(), (radius * 1.15) / narrow);
    s.controls.target.copy(target);
    s.controls.update();
    s.render();
  }, [size, look]);

  useEffect(() => {
    const s = ref.current;
    if (!s || !play) return;
    const view = new SimView(play);
    s.scene.add(view.group);
    s.render();
    const stop = play.subscribe((cut) => {
      view.update(cut);
      s.render();
    });
    return () => {
      stop();
      s.scene.remove(view.group);
      view.dispose();
      s.render();
    };
  }, [play]);

  useEffect(() => {
    const s = ref.current;
    if (!s || !still || play) return;
    const mesh = cutMesh(still);
    s.scene.add(mesh);
    s.render();
    return () => {
      s.scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
      s.render();
    };
  }, [play, still]);

  return <div ref={host} style={{ position: 'absolute', inset: 0, overflow: 'hidden' }} onContextMenu={(e) => e.preventDefault()} />;
}
