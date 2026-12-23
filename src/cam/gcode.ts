// Reads G-code for the simulator, BilldCAM's own or another program's. It
// follows a file the way Mach3 would and turns it into straight moves.
//
// The rule: nothing is skipped quietly. A line that could move the machine in a
// way this can't follow ends the reading there, because every position after it
// would be a guess. Lines that are only shown roughly are listed too.

import { MM_PER_INCH, type Units } from '../core/units';

export type BitShape = 'flat' | 'ball' | 'vbit';

/** What a file's comments say about a bit. Anything not said is left out. */
export interface BitHint {
  /** The comment itself. */
  readonly text?: string;
  readonly type?: BitShape;
  /** mm */
  readonly diameter?: number;
  /** V-bits: the included angle, degrees. */
  readonly angle?: number;
}

export interface GcodeTool {
  /** The T number; null when the file never names one. */
  readonly number: number | null;
  readonly hint: BitHint;
}

export interface GcodeProblem {
  /** One-based. */
  readonly line: number;
  readonly text: string;
  readonly message: string;
  /** Nothing after this line is simulated. */
  readonly stops: boolean;
}

export interface GcodePart {
  readonly name: string;
  /** Index of its first move. */
  readonly first: number;
}

/** Straight moves, in machine coordinates (mm from the file's zero). */
export interface GcodeMotion {
  /** Six numbers a move: from x y z, to x y z. */
  readonly path: Float64Array;
  /** mm/min; negative for a rapid. */
  readonly speed: Float64Array;
  readonly line: Uint32Array;
  /** Index into `tools`. */
  readonly tool: Uint16Array;
  readonly tools: readonly GcodeTool[];
  readonly parts: readonly GcodePart[];
  readonly problems: readonly GcodeProblem[];
  /** The units the file says it is in, or null when it doesn't. */
  readonly units: Units | null;
  /** Box around the cutting moves (the bit's tip), or null when there are none. */
  readonly bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] } | null;
}

/** Speed rapids are shown at, mm/min (about 200 in/min, as in the time estimates). */
export const RAPID_SPEED = 5000;
/** Speed shown for cuts in a file that gives no feed rate, mm/min. */
const NO_FEED = 1000;
/** Arcs become lines that stray no further than this, mm. */
const ARC_ERROR = 0.004;
/** How far an arc's two ends may differ in distance from its centre, mm. */
const ARC_SLACK = 0.05;

type Axis = 0 | 1 | 2;
const AXES: Record<string, Axis> = { X: 0, Y: 1, Z: 2 };

/** Settings that move nothing and change nothing the simulator shows. */
const QUIET_G = new Set([4, 15, 40, 43, 44, 49, 50, 61, 64, 69, 92.1, 92.2, 92.3, 94, 96, 97]);
const QUIET_M = new Set([0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 48, 49]);
const DRILLS = new Set([73, 81, 82, 83, 85, 86, 89]);
/** Why a G-code can't be followed; any not known at all gets a plain message. */
const STOP_G: Record<string, string> = {
  10: 'changes the zero',
  12: 'circular pocket cycle',
  13: 'circular pocket cycle',
  16: 'polar coordinates',
  31: 'probing',
  41: 'cutter compensation, so the path depends on the machine',
  42: 'cutter compensation, so the path depends on the machine',
  51: 'scaling',
  52: 'changes the zero',
  68: 'rotated coordinates',
  92: 'changes the zero',
};
const STOP_M: Record<string, string> = { 47: 'repeats the program', 97: 'subprogram', 98: 'subprogram', 99: 'subprogram' };

interface Words {
  readonly g: number[];
  readonly m: number[];
  readonly v: Map<string, number>;
}

/** What a comment says about the bit, when it describes tool `n` (or any tool, when n is null). */
export function bitHint(comment: string, n: number | null, units: Units): BitHint | null {
  const c = comment.trim();
  const m = /^(?:TOOL\s*#?\s*|T)0*(\d+)\b\s*[:=-]?\s*(.*)$/i.exec(c) ?? /^0*(\d+)\s*=\s*(.*)$/.exec(c);
  if (!m || (n !== null && Number(m[1]) !== n)) return null;
  const rest = m[2]!;
  const mm = (v: number, u?: string) => (u ? /^mm/i.test(u) : units === 'mm') ? v : v * MM_PER_INCH;
  const frac = (t: string) => {
    const f = /^(?:(\d+)[\s-]+)?(\d+)\/(\d+)$/.exec(t);
    return f ? Number(f[1] ?? 0) + Number(f[2]) / Number(f[3]) : Number(t);
  };
  let diameter: number | undefined;
  // Fusion: D=0.25 CR=0. TAPER=45deg. Others: a size with its unit, 1/4" or 0.25 inch or 6 mm.
  const d = /\bD=\s*(\d*\.?\d+)/i.exec(rest);
  const size = /((?:\d+[\s-]+)?\d+\/\d+|\d*\.?\d+)\s*(mm|inch(?:es)?|in\b|")/i.exec(rest);
  if (d) diameter = mm(Number(d[1]));
  else if (size) diameter = mm(frac(size[1]!), size[2]);
  if (!(diameter! > 0)) diameter = undefined;

  const corner = /\bCR=\s*(\d*\.?\d+)/i.exec(rest);
  const cr = corner ? mm(Number(corner[1])) : 0;
  const taper = /\bTAPER=\s*(\d*\.?\d+)/i.exec(rest);
  const deg = /(\d*\.?\d+)\s*(?:deg|°)/i.exec(rest.replace(/\bTAPER=\S*/i, ''));
  let type: BitShape | undefined;
  let angle: number | undefined;
  if (/taper(?!=)|bull|round|ogee|cove|drill|form|dovetail|thread/i.test(rest)) type = undefined;
  else if (/v[\s-]?(bit|carv|groov)|engrav|chamfer/i.test(rest)) {
    type = 'vbit';
    // Fusion's taper is measured from the bit's centre line.
    if (taper) angle = 2 * Number(taper[1]);
    else if (deg) angle = Number(deg[1]);
    if (!(angle! > 0 && angle! < 180)) angle = undefined;
  } else if (/ball/i.test(rest)) type = 'ball';
  else if (cr > 0) type = diameter !== undefined && Math.abs(cr - diameter / 2) < 0.01 ? 'ball' : undefined;
  else if (/end\s*mill|flat|cut\b|compression|straight/i.test(rest)) type = 'flat';
  return { text: c, ...(type ? { type } : {}), ...(diameter ? { diameter } : {}), ...(angle ? { angle } : {}) };
}

/**
 * Read a program. `assume` is the unit used when the file doesn't say.
 * `name` is what its first toolpath is called when no comment says.
 */
export function readGcode(text: string, assume: Units, name = 'G-code', progress: (done: number) => void = () => {}): GcodeMotion {
  const path: number[] = [];
  const speed: number[] = [];
  const lineOf: number[] = [];
  const toolOf: number[] = [];
  const problems: GcodeProblem[] = [];
  const seen = new Set<string>();
  const parts: GcodePart[] = [];
  const toolNumbers: (number | null)[] = [];
  const toolComments: string[] = [];

  const lines = text.split(/\r\n|\n|\r/);
  // A file with no tool change can still name its bit with a bare T.
  const changes = lines.some((l) => /\bM0*6(?!\d)/i.test(l.replace(/\([^)]*\)|;.*$/g, ' ').replace(/([A-Z])/gi, ' $1')));

  let stated: Units | null = null;
  let k = assume === 'in' ? MM_PER_INCH : 1;
  /** Where the bit is, mm. NaN: not known yet, or somewhere up at the machine's home. */
  const at: [number, number, number] = [NaN, NaN, NaN];
  let motion: number | null = null;
  let plane: 17 | 18 | 19 = 17;
  let relative = false;
  let centres: 'relative' | 'absolute' | null = null;
  let inverse = false;
  let feed = NaN;
  let picked: number | null = null;
  let tool = -1;
  let offset: number | null = null;
  let returnToR = false;
  let drill: { z: number; r: number; q: number } | null = null;
  /** The name for the next stretch of moves, and whether one is due. */
  let nextName: string | null = null;
  let newPart = true;
  /** Whether the current stretch has cut anything yet; until then a comment can still name it. */
  let hasCut = false;
  let listed = false;
  let stop = false;

  const useTool = (n: number | null) => {
    const i = toolNumbers.indexOf(n);
    const next = i >= 0 ? i : toolNumbers.push(n) - 1;
    if (next !== tool) newPart = true;
    tool = next;
  };

  for (let ln = 1; ln <= lines.length && !stop; ln++) {
    if (ln % 1000 === 0) progress(ln / lines.length);
    const raw = lines[ln - 1]!;
    const problem = (message: string, stops: boolean) => {
      // The same remark once is enough; one that stops is always the last.
      if (!stops && seen.has(message)) return;
      seen.add(message);
      problems.push({ line: ln, text: raw.trim().slice(0, 120), message, stops });
      if (stops) stop = true;
    };

    // Comments: they name toolpaths and bits, and move nothing.
    const comments: string[] = [];
    const code = raw
      .replace(/\(([^)]*)\)?/g, (_, c: string) => (comments.push(c.trim()), ' '))
      .replace(/;(.*)$/, (_, c: string) => (comments.push(c.trim()), ' '))
      .replace(/\)/g, ' ')
      .trim()
      .toUpperCase();
    for (const c of comments) {
      if (!c) continue;
      if (bitHint(c, null, 'mm')) {
        toolComments.push(c);
        continue;
      }
      const op = /^Operation\s+\d+\s*:\s*(.+)$/i.exec(c);
      if (op) {
        nextName = op[1]!;
        newPart = true;
        listed = true;
      } else if (/^Toolpaths? used in this file/i.test(c)) {
        listed = false;
        nextName = '';
      } else if (path.length) {
        // A comment on its own line between moves starts the next toolpath.
        if (!code.replace(/^N\s*\d+/, '').trim() && /[A-Z]/i.test(c) && !/^Description/i.test(c)) {
          const title = c.replace(/^Toolpath\s*[:-]*\s*/i, '');
          if (hasCut) {
            nextName = title;
            newPart = true;
          } else if (newPart) nextName = title;
          else parts[parts.length - 1] = { ...parts[parts.length - 1]!, name: title };
        }
      } else if (nextName === '') {
        nextName = c;
        listed = true;
      } else if (!listed && !/[:=]|file|post|machine|material|created|copyright|home|origin|units/i.test(c)) nextName = c;
    }
    if (!code || code === '%' || /^N\s*\d+\s*%?$/.test(code)) continue;
    if (code.startsWith('/')) problem('Optional line (starts with /), read as if it runs', false);

    // Words: a letter and its number.
    const words: Words = { g: [], m: [], v: new Map() };
    const left = code
      .replace(/^\//, '')
      .replace(/%/g, '')
      .replace(/([A-Z])\s*([+-]?(?:\d+\.?\d*|\.\d+))/g, (_, l: string, n: string) => {
        const v = Number(n);
        if (l === 'G') words.g.push(v);
        else if (l === 'M') words.m.push(v);
        else words.v.set(l, v);
        return '';
      })
      .trim();
    if (left) {
      problem(/[#[\]=]/.test(left) ? 'Variables and formulas can’t be read' : `Can’t read “${left.slice(0, 20)}”`, true);
      break;
    }
    const v = words.v;
    const has = (l: string) => v.has(l);
    const moves = has('X') || has('Y') || has('Z');

    // Settings first, as the machine takes them, then the move.
    let machine = false;
    let home = false;
    for (const g of words.g) {
      if (g <= 3 && Number.isInteger(g)) {
        motion = g;
        drill = null;
      } else if (DRILLS.has(g)) {
        motion = g;
        drill = null;
      } else if (g === 80) {
        motion = null;
        drill = null;
      } else if (g === 17 || g === 18 || g === 19) plane = g;
      else if (g === 20 || g === 70) {
        k = MM_PER_INCH;
        stated ??= 'in';
      } else if (g === 21 || g === 71) {
        k = 1;
        stated ??= 'mm';
      } else if (g === 28 || g === 30) home = true;
      else if (g === 53) machine = true;
      else if (g >= 54 && g < 60) {
        if (offset !== null && offset !== g) problem(`G${offset} and G${g} are shown from the same zero`, false);
        offset = g;
      } else if (g === 90) relative = false;
      else if (g === 91) relative = true;
      else if (g === 90.1) centres = 'absolute';
      else if (g === 91.1) centres = 'relative';
      else if (g === 93) inverse = true;
      else if (g === 95) {
        inverse = false;
        problem('Feed per turn (G95): times are wrong', false);
      } else if (g === 98) returnToR = false;
      else if (g === 99) returnToR = true;
      else if (!QUIET_G.has(g)) problem(STOP_G[g] ? `G${g}: ${STOP_G[g]}` : `G${g} isn’t known`, true);
      if (g === 94) inverse = false;
    }
    if (stop) break;
    if (has('T')) {
      picked = v.get('T')!;
      if (!changes) useTool(picked);
    }
    let end = false;
    for (const m of words.m) {
      if (m === 6) useTool(picked);
      else if (m === 2 || m === 30) end = true;
      else if (STOP_M[m]) problem(`M${m}: ${STOP_M[m]}`, true);
      else if (!QUIET_M.has(m)) problem(`M${m} runs something on the machine that isn’t shown`, false);
    }
    if (stop) break;
    if (has('F') && !inverse) feed = v.get('F')! * k;
    for (const a of ['A', 'B', 'C', 'U', 'V', 'W']) if (has(a)) problem(`${a} axis moves can’t be shown`, true);
    if (stop) break;

    const push = (to: readonly [number, number, number], mmPerMin: number) => {
      const from = [at[0], at[1], at[2]].map((p, i) => (Number.isNaN(p) && i < 2 ? 0 : p));
      if (from[0] !== to[0] || from[1] !== to[1] || from[2] !== to[2]) {
        if (tool < 0) useTool(changes ? null : picked);
        if (newPart) {
          parts.push({ name: nextName || (parts.length ? `${name} ${parts.length + 1}` : name), first: speed.length });
          newPart = false;
          hasCut = false;
          nextName = null;
        }
        path.push(from[0]!, from[1]!, from[2]!, to[0], to[1], to[2]);
        speed.push(mmPerMin);
        if (mmPerMin > 0) hasCut = true;
        lineOf.push(ln);
        toolOf.push(tool);
      }
      [at[0], at[1], at[2]] = to;
    };
    const rapid = (to: readonly [number, number, number]) => push(to, -RAPID_SPEED);

    if (home || machine) {
      // Off to the machine's own positions: all that is known is that Z goes up.
      if (home || has('Z')) {
        if (!Number.isNaN(at[0])) rapid([at[0], at[1], NaN]);
        at[2] = NaN;
      }
      const name = home ? 'Machine home (G28)' : 'Machine position (G53)';
      const across = machine ? has('X') || has('Y') : !moves || has('X') || has('Y');
      problem(`${name} is shown as a lift${across ? ', without the move across' : ''}`, false);
      if (end) break;
      continue;
    }

    const target = (): [number, number, number] => {
      const to: [number, number, number] = [at[0], at[1], at[2]];
      for (const [l, i] of Object.entries(AXES)) {
        if (!has(l)) continue;
        const n = v.get(l)! * k;
        to[i] = relative ? (Number.isNaN(to[i]!) ? NaN : to[i]!) + n : n;
      }
      if (Number.isNaN(to[0])) to[0] = 0;
      if (Number.isNaN(to[1])) to[1] = 0;
      return to;
    };
    const unknownStep = () => relative && (['X', 'Y', 'Z'] as const).some((l) => has(l) && Number.isNaN(at[AXES[l]!]!));

    if (moves || ((motion === 2 || motion === 3) && (has('I') || has('J') || has('K')))) {
      if (motion === null) problem('A move before any G0 or G1', true);
      else if (unknownStep()) problem('A relative move (G91) from a position the file doesn’t give', true);
      if (stop) break;
      if (motion === 0) rapid(target());
      else {
        let f = feed;
        if (inverse) f = NaN;
        else if (!(feed > 0)) {
          problem('Cutting move with no feed rate: times are wrong', false);
          f = NO_FEED;
        }
        const to = target();
        if (motion! <= 3 && Number.isNaN(to[2])) problem('Cutting move before any Z height is given', false);
        /** The feed for a move this long; inverse-time F is how many of them fit in a minute. */
        const rate = (length: number) => {
          if (!inverse) return f;
          const F = v.get('F');
          return F && F > 0 && length > 0 ? length * F : NO_FEED;
        };
        if (motion === 1) push(to, rate(Math.hypot(...to.map((p, i) => p - (Number.isNaN(at[i]!) ? p : at[i]!)))));
        else if (motion === 2 || motion === 3) {
          const err = arc(to, motion === 2, rate, push);
          if (err) problem(err, true);
        } else {
          const err = drillHole(to, f, push, rapid);
          if (err) problem(err, true);
        }
      }
    }
    if (end) break;

    function arc(to: [number, number, number], clockwise: boolean, rate: (l: number) => number, go: typeof push): string | null {
      // The plane's two axes in the order that makes G3 counter-clockwise, and the axis across it.
      const [u, w, across, ku, kw] = plane === 17 ? ([0, 1, 2, 'I', 'J'] as const) : plane === 18 ? ([2, 0, 1, 'K', 'I'] as const) : ([1, 2, 0, 'J', 'K'] as const);
      const a = [Number.isNaN(at[0]) ? 0 : at[0], Number.isNaN(at[1]) ? 0 : at[1], at[2]] as const;
      const [au, aw, bu, bw] = [a[u], a[w], to[u], to[w]];
      if ([au, aw, bu, bw].some(Number.isNaN)) return 'An arc before the position is given';
      const same = Math.hypot(bu - au, bw - aw) < 1e-6;
      let cu: number;
      let cw: number;
      if (has('R')) {
        const R = v.get('R')! * k;
        const d = Math.hypot(bu - au, bw - aw);
        if (same || d > 2 * Math.abs(R) + 2 * ARC_SLACK) return 'This arc’s radius doesn’t fit its ends';
        const h = Math.sqrt(Math.max(0, R * R - (d * d) / 4));
        const s = clockwise === R > 0 ? 1 : -1;
        cu = (au + bu) / 2 + (s * h * (bw - aw)) / d;
        cw = (aw + bw) / 2 - (s * h * (bu - au)) / d;
      } else {
        if (!has(ku) && !has(kw)) return 'An arc with no centre';
        const iu = (v.get(ku) ?? 0) * k;
        const iw = (v.get(kw) ?? 0) * k;
        const off = (x: number, y: number) => Math.abs(Math.hypot(au - x, aw - y) - Math.hypot(bu - x, bw - y));
        const rel = [au + iu, aw + iw] as const;
        const abs = [has(ku) ? iu : au, has(kw) ? iw : aw] as const;
        const slack = ARC_SLACK;
        let c = centres === 'absolute' ? abs : rel;
        if (off(...c) > slack) {
          // The file didn't say how centres are written, and only the other way fits.
          if (centres !== null || off(...abs) > slack) return 'This arc’s ends don’t fit its centre';
          c = abs;
          problem('Arc centres are read as absolute (G90.1). Check the machine is set that way', false);
        }
        [cu, cw] = c;
      }
      const r0 = Math.hypot(au - cu, aw - cw);
      const r1 = Math.hypot(bu - cu, bw - cw);
      const a0 = Math.atan2(aw - cw, au - cu);
      let sweep = Math.atan2(bw - cw, bu - cu) - a0;
      if (same) sweep = clockwise ? -2 * Math.PI : 2 * Math.PI;
      else if (clockwise && sweep >= 0) sweep -= 2 * Math.PI;
      else if (!clockwise && sweep <= 0) sweep += 2 * Math.PI;
      const r = Math.max(r0, r1);
      const step = r > ARC_ERROR ? 2 * Math.acos(1 - ARC_ERROR / r) : Math.PI / 2;
      const n = Math.max(1, Math.ceil(Math.abs(sweep) / step));
      const f = rate(Math.hypot(Math.abs(sweep) * r, to[across] - a[across]));
      for (let i = 1; i <= n; i++) {
        if (i === n) {
          go(to, f);
          break;
        }
        const t = i / n;
        const q: [number, number, number] = [0, 0, 0];
        q[u] = cu + (r0 + (r1 - r0) * t) * Math.cos(a0 + sweep * t);
        q[w] = cw + (r0 + (r1 - r0) * t) * Math.sin(a0 + sweep * t);
        q[across] = a[across] + (to[across] - a[across]) * t;
        go(q, f);
      }
      return null;
    }

    function drillHole(to: [number, number, number], f: number, go: typeof push, fast: typeof rapid): string | null {
      if (relative || plane !== 17 || has('L')) return `G${motion} drilling with relative moves, repeats or another plane`;
      const z = has('Z') ? v.get('Z')! * k : drill?.z;
      const r = has('R') ? v.get('R')! * k : drill?.r;
      const q = has('Q') ? v.get('Q')! * k : drill?.q ?? 0;
      if (z === undefined || r === undefined) return `G${motion} drilling without its Z and R`;
      if (motion === 83 && !(q > 0)) return 'G83 drilling without its Q';
      drill = { z, r, q };
      const start = at[2];
      const [x, y] = to;
      fast([x, y, start]);
      if (!(start < r)) fast([x, y, r]);
      else go([x, y, r], -RAPID_SPEED);
      if (motion === 83) {
        for (let d = r - q; ; d -= q) {
          const deep = Math.max(z, d);
          go([x, y, deep], f);
          if (deep <= z) break;
          fast([x, y, r]);
          fast([x, y, deep + 0.25]);
        }
      } else go([x, y, z], f);
      const back = returnToR || !(start > r) ? (Number.isNaN(start) && !returnToR ? NaN : r) : start;
      if (motion === 85 || motion === 89) go([x, y, r], f);
      fast([x, y, back]);
      return null;
    }
  }

  // Heights the file doesn't give are up out of the way: as high as it ever goes.
  let high = -Infinity;
  for (let i = 2; i < path.length; i += 3) if (path[i]! > high) high = path[i]!;
  if (!Number.isFinite(high)) high = 0;
  for (let i = 2; i < path.length; i += 3) if (Number.isNaN(path[i]!)) path[i] = high;

  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let n = 0; n < speed.length; n++) {
    if (speed[n]! < 0) continue;
    for (let i = 0; i < 6; i++) {
      const p = path[n * 6 + i]!;
      if (p < min[i % 3]!) min[i % 3] = p;
      if (p > max[i % 3]!) max[i % 3] = p;
    }
  }
  const u = stated ?? assume;
  const tools = toolNumbers.map((n): GcodeTool => {
    // A file for one bit may only name it in a comment.
    const hint = toolComments.map((c) => bitHint(c, toolNumbers.length === 1 && n === null ? null : n, u)).find((h) => h !== null);
    const only = n === null && hint ? Number(/\d+/.exec(hint.text!)![0]) : n;
    return { number: only, hint: hint ?? {} };
  });
  return {
    path: Float64Array.from(path),
    speed: Float64Array.from(speed),
    line: Uint32Array.from(lineOf),
    tool: Uint16Array.from(toolOf),
    tools,
    parts,
    problems,
    units: stated,
    bounds: Number.isFinite(min[0]) ? { min, max } : null,
  };
}
