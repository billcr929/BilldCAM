// Commands for the feature list: add, change, rename, turn off, reorder and
// delete build steps. Steps are named by BilldCAM (Extrude1, Pocket1,
// Cutout 1, Carve 1) until the user renames them.

import type { BilldDocument, BuildStep, Exprs, Go, Level, Profile, StartFrom, StepKind } from './model';
import { plainName } from './expr';

export interface StepSpec {
  readonly kind: StepKind;
  readonly profiles: readonly Profile[];
  readonly start: StartFrom;
  readonly go: Go;
  /** Carves only; see BuildStep.wallAngle. */
  readonly wallAngle?: number;
  /** Equations behind the numbers above; see BuildStep.exprs. */
  readonly exprs?: Exprs;
  /** Cuts and carves only; see BuildStep.side. */
  readonly side?: 'bottom';
}

/** Wall angle a new carve starts with: a 60° V-bit. */
export const DEFAULT_WALL_ANGLE = 30;

export type StepCommand =
  | ({ readonly type: 'addStep' } & StepSpec)
  | ({ readonly type: 'updateStep'; readonly id: string } & Partial<StepSpec>)
  | { readonly type: 'renameStep'; readonly id: string; readonly name: string }
  | { readonly type: 'setStepEnabled'; readonly id: string; readonly enabled: boolean }
  | { readonly type: 'moveStep'; readonly id: string; readonly toIndex: number }
  | { readonly type: 'deleteStep'; readonly id: string };

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

/** What BilldCAM calls a step of this kind: a cut that goes through is a cutout. */
export function namePrefix(kind: StepKind, go: Go): string {
  if (kind === 'extrude') return 'Extrude';
  if (kind === 'carve') return 'Carve';
  return go.kind === 'through' ? 'Cutout' : 'Pocket';
}

function nextName(steps: readonly BuildStep[], prefix: string): string {
  let n = 0;
  // Names have no space ("Pocket1") so equations can use them; older files had one.
  const re = new RegExp(`^${prefix} ?(\\d+)$`);
  for (const s of steps) n = Math.max(n, Number(re.exec(s.name)?.[1] ?? 0));
  const taken = new Set(steps.map((s) => plainName(s.name)));
  do n++;
  while (taken.has(plainName(`${prefix}${n}`)));
  return `${prefix}${n}`;
}

/** Ids of the steps whose values this step uses. */
export function stepRefs(s: Pick<BuildStep, 'start' | 'go'>): string[] {
  const out: string[] = [];
  const lv = (l: StartFrom | Level) => l.kind === 'value' && out.push(l.stepId);
  lv(s.start);
  if (s.go.kind === 'upTo') lv(s.go.level);
  return out;
}

export function checkSpec(doc: BilldDocument, spec: StepSpec, before: number, self?: string): string | null {
  if (spec.kind !== 'extrude' && spec.kind !== 'cut' && spec.kind !== 'carve') return 'Unknown step kind';
  if (spec.profiles.length === 0) return 'Pick one or more closed shapes or areas first';
  if (spec.go.kind === 'distance' && !(Number.isFinite(spec.go.d) && spec.go.d > 0)) return 'Distance must be more than zero';
  if (spec.go.kind === 'through' && spec.kind === 'extrude') return 'An extrude can’t go through';
  if (spec.side !== undefined && spec.side !== 'bottom') return 'Unknown side';
  if (spec.wallAngle !== undefined && !(Number.isFinite(spec.wallAngle) && spec.wallAngle >= 0 && spec.wallAngle < 89)) {
    return 'Wall angle must be from 0° to less than 89°';
  }
  const levels: (StartFrom | Level)[] = [spec.start];
  if (spec.go.kind === 'upTo') levels.push(spec.go.level);
  for (const l of levels) {
    if (l.kind === 'height' && !Number.isFinite(l.z)) return 'Height is not a number';
    if (l.kind !== 'value') continue;
    if (l.stepId === self) return 'A step can’t use its own values';
    const j = doc.steps.findIndex((s) => s.id === l.stepId);
    if (j < 0) return 'That step no longer exists';
    if (j >= before) return `${doc.steps[j]!.name} comes after this step`;
  }
  return null;
}

/** Steps after `order` changes must still only use steps above them. */
function checkOrder(steps: readonly BuildStep[]): string | null {
  const seen = new Map<string, string>();
  for (const s of steps) {
    for (const r of stepRefs(s)) {
      if (!seen.has(r)) {
        const used = steps.find((x) => x.id === r);
        if (used) return `${s.name} uses ${used.name}, so it must stay below it`;
      }
    }
    seen.set(s.id, s.name);
  }
  return null;
}

/** The boxes a step has: only the ones its start and go use, and a wall angle on carves. */
function hasBox(key: string, kind: StepKind, start: StartFrom, go: Go): boolean {
  if (key === 'd') return go.kind === 'distance';
  if (key === 'startZ') return start.kind === 'height';
  if (key === 'toZ') return go.kind === 'upTo' && go.level.kind === 'height';
  return key === 'wallAngle' && kind === 'carve';
}

/** A tidy spec: only carves have a wall angle (or get the default), extrudes have no side, and equations only stay for boxes it has. */
function specOf(s: StepSpec): StepSpec {
  const { kind, profiles, start, go } = s;
  const exprs = Object.entries(s.exprs ?? {}).filter(([k]) => hasBox(k, kind, start, go));
  return {
    kind,
    profiles,
    start,
    go,
    ...(kind === 'carve' ? { wallAngle: s.wallAngle ?? DEFAULT_WALL_ANGLE } : {}),
    ...(s.side && kind !== 'extrude' ? { side: s.side } : {}),
    ...(exprs.length ? { exprs: Object.fromEntries(exprs) } : {}),
  };
}

export function applyStepCommand(doc: BilldDocument, cmd: StepCommand): Result {
  const at = 'id' in cmd ? doc.steps.findIndex((s) => s.id === cmd.id) : -1;
  if ('id' in cmd && at < 0) return { ok: false, error: `No step ${cmd.id}` };
  const step = doc.steps[at]!;
  const replace = (s: BuildStep): BilldDocument => ({ ...doc, steps: doc.steps.map((x, i) => (i === at ? s : x)) });

  switch (cmd.type) {
    case 'addStep': {
      const spec = specOf(cmd);
      const err = checkSpec(doc, spec, doc.steps.length);
      if (err) return { ok: false, error: err };
      const s: BuildStep = {
        id: `S${doc.nextId}`,
        name: nextName(doc.steps, namePrefix(spec.kind, spec.go)),
        autoName: true,
        ...spec,
        enabled: true,
      };
      return { ok: true, doc: { ...doc, steps: [...doc.steps, s], nextId: doc.nextId + 1 } };
    }
    case 'updateStep': {
      // A number sent without an equation replaces the equation that was behind it.
      const kept = Object.entries(step.exprs ?? {}).filter(([k]) => !(k === 'wallAngle' ? 'wallAngle' in cmd : k === 'startZ' ? cmd.start : cmd.go));
      const spec = specOf({
        kind: cmd.kind ?? step.kind,
        profiles: cmd.profiles ?? step.profiles,
        start: cmd.start ?? step.start,
        go: cmd.go ?? step.go,
        wallAngle: 'wallAngle' in cmd ? cmd.wallAngle : step.wallAngle,
        side: 'side' in cmd ? cmd.side : step.side,
        exprs: { ...Object.fromEntries(kept), ...cmd.exprs },
      });
      const err = checkSpec(doc, spec, at, step.id);
      if (err) return { ok: false, error: err };
      let name = step.name;
      const prefix = namePrefix(spec.kind, spec.go);
      if (step.autoName && !new RegExp(`^${prefix} ?\\d+$`).test(name)) name = nextName(doc.steps, prefix);
      const { wallAngle: _angle, side: _side, exprs: _exprs, ...rest } = step;
      return { ok: true, doc: replace({ ...rest, ...spec, name }) };
    }
    case 'renameStep': {
      const name = cmd.name.trim();
      if (!name) return { ok: false, error: 'Name is empty' };
      // Equations ignore spaces and capitals, so names that differ only there would be the same one.
      const plain = plainName(name);
      if (plain === 'stock' || doc.steps.some((s) => s.id !== step.id && plainName(s.name) === plain)) return { ok: false, error: `${name} is already used` };
      return { ok: true, doc: replace({ ...step, name, autoName: false }) };
    }
    case 'setStepEnabled':
      return { ok: true, doc: replace({ ...step, enabled: cmd.enabled }) };
    case 'moveStep': {
      const to = Math.max(0, Math.min(doc.steps.length - 1, Math.trunc(cmd.toIndex)));
      if (to === at) return { ok: false, error: 'Step is already there' };
      const steps = [...doc.steps];
      steps.splice(at, 1);
      steps.splice(to, 0, step);
      const err = checkOrder(steps);
      if (err) return { ok: false, error: err };
      return { ok: true, doc: { ...doc, steps } };
    }
    case 'deleteStep':
      // Steps that used its values turn red until they are changed; nothing is quietly guessed.
      return { ok: true, doc: { ...doc, steps: doc.steps.filter((s) => s.id !== step.id) } };
  }
}
