import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PHASES, currentPhase, readyIn, tick, type Tested } from './phases';
import { SECTIONS } from './sectionList';
import { DEFAULT_SETTINGS, loadSettings, loadTested, saveSettings, saveTested } from './settings';

const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
});

describe('phase checklist', () => {
  const pieces = PHASES.flatMap((p) => p.pieces);
  it('has a switch for every section, once', () => {
    expect(pieces.flatMap((p) => p.section ?? []).sort()).toEqual(SECTIONS.map((s) => s.id).sort());
    expect(new Set([...pieces, ...PHASES].map((p) => p.id)).size).toBe(pieces.length + PHASES.length);
  });
  it('has a project for everything that can be tried', () => {
    expect(pieces.filter((p) => !p.building && !p.test)).toEqual([]);
  });
  it('moves to the next phase when all of one is ticked', () => {
    let tested: Tested = {};
    expect(currentPhase(tested)).toBe(PHASES[0]);
    for (const p of readyIn(PHASES[0]!)) tested = tick(tested, p.id, new Date(0));
    expect(currentPhase(tested)).toBe(PHASES[1]);
    expect(currentPhase(tick(tested, 'cam', new Date(0)))).toBe(PHASES[0]);
  });
});

describe('settings kept on the computer', () => {
  it('start with inches and a greyscale depth map', () => {
    expect(loadSettings()).toEqual({ units: 'in', depth: 'grey' });
  });
  it('come back as saved', () => {
    saveSettings({ units: 'mm', depth: 'off' });
    saveTested({ cam: '2026-12-23T00:00:00.000Z' });
    expect(loadSettings()).toEqual({ units: 'mm', depth: 'off' });
    expect(loadTested()).toEqual({ cam: '2026-12-23T00:00:00.000Z' });
  });
  it('fall back when what is stored makes no sense', () => {
    for (const bad of ['{', '3', 'null', '[]', '{"units":"ft","depth":1}']) {
      kept.set('billdcam.settings.v1', bad);
      kept.set('billdcam.tested.v1', bad);
      expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
      expect(loadTested()).toEqual({});
    }
  });
});
