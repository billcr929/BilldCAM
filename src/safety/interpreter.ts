// A second reading of the G-code, written from each machine's documented behaviour and
// sharing nothing with src/cam (not even the parser its simulator uses). If
// the app and its own simulator misread a line the same way, this one won't.
//
// It is strict: any word it doesn't know is a problem, because a word nobody
// planned for is exactly what should not reach the machine.

export interface Pos {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface Motion {
  readonly kind: 'rapid' | 'feed';
  /** Program line, counted from 1. */
  readonly line: number;
  /** Machine coordinates, mm. NaN where the program can't know the position. */
  readonly from: Pos;
  readonly to: Pos;
  /** Points along the move, ending at `to`: one for a line, many for an arc. */
  readonly path: readonly Pos[];
  /** mm/min; NaN when none has been set. */
  readonly feed: number;
  /** Turning speed; 0 when the spindle is off. */
  readonly rpm: number;
  /** Which "( Operation n: … )" it belongs to, from 1; 0 before the first. */
  readonly operation: number;
  /** The last T changed to with M6, or null for the bit loaded before the start. */
  readonly tool: number | null;
}

export interface Problem {
  readonly line: number;
  readonly text: string;
}

export interface Program {
  readonly motions: readonly Motion[];
  readonly problems: readonly Problem[];
}

export type Dialect = 'mach3' | 'mach4' | 'grbl' | 'linuxcnc';

const IGNORED_G = new Set([17, 40, 49, 54, 64, 80, 94]);
/** GRBL 1.1 stops the job on anything else (gnea/grbl gcode.c). */
const GRBL_G = new Set([0, 1, 2, 3, 4, 17, 20, 21, 40, 54, 80, 90, 91.1, 94]);
/** GRBL's line buffer holds 80 bytes, one kept for the end; senders count the comment too. */
const GRBL_LINE = 79;
/** LinuxCNC reads at most 255 characters of a line. */
const LINUXCNC_LINE = 255;

/** Things a machine objects to in a line's raw text, before its words are read. */
function rawProblems(raw: string, dialect: Dialect): string[] {
  const out: string[] = [];
  if (/^\s*(N\d+\s*)?%/.test(raw)) out.push('% in the program');
  if (/^\s*(N\d+\s*)?O/i.test(raw)) out.push('O word');
  if (dialect === 'mach3') return out;
  if (/[^\x20-\x7e]/.test(raw)) out.push('Not plain text');
  if (/^\s*(N\d+\s*)?[^%\s].*%/.test(raw)) out.push('% in the program');
  if (dialect === 'grbl') {
    // GRBL obeys these as they arrive, even inside a comment.
    if (/[!?~]/.test(raw)) out.push('Holds a GRBL live command (! ? ~)');
    if (raw.length > GRBL_LINE) out.push('Line too long for GRBL');
  }
  if (dialect === 'linuxcnc') {
    if (/\(\s*(msg|debug|print|log|logopen|logappend|logclose|probeopen|probeclose|abort|py|pyrun)\b/i.test(raw)) out.push('Comment LinuxCNC would act on');
    if (raw.length > LINUXCNC_LINE) out.push('Line too long for LinuxCNC');
  }
  return out;
}
/** Largest gap between an arc and its straight pieces, mm. */
const CHORD = 0.002;
/** Mach3 stops on an arc whose two ends differ by more than this in distance from its centre: 0.0002" or 0.002 mm. */
const arcMismatch = (mm: number) => (mm === 1 ? 0.002 : 0.0002 * mm);

export function interpret(gcode: string, dialect: Dialect = 'mach3'): Program {
  const motions: Motion[] = [];
  const problems: Problem[] = [];
  let mm = NaN; // mm per program unit
  let absolute = false;
  let centresRelative = false;
  let mode: 0 | 1 | 2 | 3 | null = null;
  let feed = NaN;
  let speed = 0;
  let spinning = false;
  let selected: number | null = null;
  let tool: number | null = null;
  /** The bit a comment tells the operator to put in at the next M0. */
  let asked: number | null = null;
  let operation = 0;
  let ended = false;
  let blendLimited = false;
  let at: Pos = { x: NaN, y: NaN, z: NaN };

  gcode.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const bad = (text: string) => problems.push({ line, text });
    rawProblems(raw, dialect).forEach(bad);
    const op = /\(\s*Operation (\d+):/.exec(raw);
    if (op) operation = Number(op[1]);
    // What the operator is told to put in at the next pause.
    const told = /\(\s*Change to T(\d+)\b/.exec(raw);
    if (told) asked = Number(told[1]);
    let text = raw.replace(/\([^()]*\)/g, ' ');
    if (/[()]/.test(text)) return void bad('Comment brackets don’t match');
    text = text.replace(/\s+/g, '').toUpperCase();
    if (!text || /^(N\d+)?%$/.test(text)) return;
    if (ended) return void bad('Code after the end of the program');
    const words = [...text.matchAll(/([A-Z])([-+]?(?:\d+\.?\d*|\.\d+))/g)].map((m) => [m[1]!, Number(m[2])] as const);
    if (words.map(([l]) => l).length === 0 || text.replace(/[A-Z][-+]?(?:\d+\.?\d*|\.\d+)/g, '') !== '') return void bad(`Can’t read “${raw.trim()}”`);

    const value = new Map<string, number>();
    const gs: number[] = [];
    const ms: number[] = [];
    for (const [letter, v] of words) {
      if (letter === 'G') gs.push(v);
      else if (letter === 'M') ms.push(v);
      else if (letter === 'N' || letter === 'O') continue;
      else if (!'XYZIJRFSTHP'.includes(letter)) bad(`Unknown word ${letter}`);
      else if (value.has(letter)) bad(`${letter} appears twice`);
      else value.set(letter, v);
    }
    if (gs.filter((g) => g >= 0 && g <= 3).length > 1) bad('Two kinds of move on one line');
    if (value.has('P') && !gs.includes(4) && !gs.includes(64)) bad('P with nothing to use it');
    if (gs.includes(4)) {
      // Seconds on GRBL and LinuxCNC; Mach3 and Mach4 can be set to read milliseconds.
      if (dialect === 'mach3' || dialect === 'mach4') bad('A wait whose length depends on the machine’s settings');
      else if (!(value.get('P')! > 0 && value.get('P')! <= 30)) bad('A wait with no sensible length');
      if (gs.length + ms.length > 1 || value.size > 1) bad('A wait shares its line');
    }
    if (gs.includes(64)) {
      const p = value.get('P');
      if (p !== undefined && Number.isNaN(mm)) bad('Corner tolerance before G20 or G21');
      // More than 0.05 mm would show as rounded corners.
      blendLimited = p !== undefined && p > 0 && p * mm <= 0.05;
    }
    for (const g of gs) {
      if (dialect !== 'mach3' && g === 49) bad('G49 drops the bit length Z may have been zeroed with');
      else if (dialect === 'grbl' && !GRBL_G.has(g)) bad(`GRBL has no G${g}`);
      if (g === 0 || g === 1 || g === 2 || g === 3) mode = g;
      else if (g === 20) mm = 25.4;
      else if (g === 21) mm = 1;
      else if (g === 90) absolute = true;
      else if (g === 91.1) centresRelative = true;
      else if (g === 43) {
        if (!value.has('H')) bad('G43 without H');
        else if (value.get('H') !== tool) bad(`Length offset H${value.get('H')} is for another bit`);
        // The offset moves where Z is, by an amount only the machine knows.
        at = { ...at, z: NaN };
      } else if (g !== 4 && !IGNORED_G.has(g)) bad(`Unknown code G${g}`);
      if (g === 80) mode = null;
    }
    // Mach3 sets feed, speed and tool before it moves.
    if (value.has('F')) {
      feed = value.get('F')! * mm;
      if (!(feed > 0)) bad('Feed rate is zero');
    }
    if (value.has('S')) speed = value.get('S')!;
    if (value.has('T')) selected = value.get('T')!;
    for (const m of ms) {
      if (dialect === 'grbl' && m === 6) bad('GRBL can’t change bits');
      if (m === 3) spinning = true;
      else if (m === 5) spinning = false;
      else if (m === 6) {
        if (spinning) bad('Bit change with the spindle on');
        if (selected === null) bad('M6 without a T');
        tool = selected;
        // The operator jogs, swaps the bit and touches off: position is anyone's guess.
        at = { x: NaN, y: NaN, z: NaN };
      } else if (m === 0) {
        // A pause: the operator may swap the bit as told, jog and touch off Z.
        if (spinning) bad('Pause with the spindle on');
        if (asked !== null) tool = asked;
        asked = null;
        at = { x: NaN, y: NaN, z: NaN };
      } else if (m === 30) {
        ended = true;
        if (spinning) bad('Program ends with the spindle on');
      } else bad(`Unknown code M${m}`);
    }

    if (!['X', 'Y', 'Z', 'I', 'J', 'R'].some((w) => value.has(w))) return;
    if (mode === null) return void bad('A position with no G0, G1, G2 or G3 in force');
    if (Number.isNaN(mm)) return void bad('Moves before G20 or G21');
    if (!absolute) return void bad('Moves before G90');
    if (dialect === 'linuxcnc' && !blendLimited) bad('Moves with no limit on corner rounding (G64 P)');
    const go = (w: string, old: number) => (value.has(w) ? value.get(w)! * mm : old);
    const to: Pos = { x: go('X', at.x), y: go('Y', at.y), z: go('Z', at.z) };
    let path: Pos[] = [to];
    if (mode === 2 || mode === 3) {
      const arc = arcPath(at, to, mode === 2, value, mm);
      if (typeof arc === 'string') bad(arc);
      else path = arc;
      if (!value.has('R') && !centresRelative) bad('Arc centres without G91.1: Mach3 may read them the other way');
    } else if (value.has('I') || value.has('J') || value.has('R')) bad('Arc words on a straight move');
    motions.push({ kind: mode === 0 ? 'rapid' : 'feed', line, from: at, to, path, feed, rpm: spinning ? speed : 0, operation, tool });
    at = to;
  });
  if (!ended) problems.push({ line: 0, text: 'No M30 at the end' });
  return { motions, problems };
}

function arcPath(from: Pos, to: Pos, clockwise: boolean, value: ReadonlyMap<string, number>, mm: number): Pos[] | string {
  const limit = arcMismatch(mm) + 1e-9;
  if (![from.x, from.y, from.z].every(Number.isFinite)) return 'Arc from an unknown position';
  let cx: number;
  let cy: number;
  if (value.has('R')) {
    const r = value.get('R')! * mm;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const d = Math.hypot(dx, dy);
    if (d < 1e-6) return 'Full circle written with R';
    if (d / 2 > Math.abs(r) + limit) return 'Arc radius is too small to reach its end';
    const h = Math.sqrt(Math.max(0, r * r - (d * d) / 4));
    // Positive R is the short way round, negative the long way.
    const side = clockwise === r > 0 ? -1 : 1;
    cx = (from.x + to.x) / 2 - (side * h * dy) / d;
    cy = (from.y + to.y) / 2 + (side * h * dx) / d;
  } else {
    if (!value.has('I') && !value.has('J')) return 'Arc without a centre';
    cx = from.x + (value.get('I') ?? 0) * mm;
    cy = from.y + (value.get('J') ?? 0) * mm;
  }
  const r0 = Math.hypot(from.x - cx, from.y - cy);
  const r1 = Math.hypot(to.x - cx, to.y - cy);
  if (r0 < 1e-6) return 'Arc with no radius';
  if (Math.abs(r0 - r1) > limit) return `Arc ends ${Math.abs(r0 - r1).toFixed(4)} mm off its circle`;
  const a0 = Math.atan2(from.y - cy, from.x - cx);
  let sweep = Math.atan2(to.y - cy, to.x - cx) - a0;
  if (Math.hypot(to.x - from.x, to.y - from.y) < 1e-9) sweep = clockwise ? -2 * Math.PI : 2 * Math.PI;
  else if (clockwise && sweep >= 0) sweep -= 2 * Math.PI;
  else if (!clockwise && sweep <= 0) sweep += 2 * Math.PI;
  const step = 2 * Math.acos(Math.max(0, 1 - CHORD / Math.max(r0, CHORD)));
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / step));
  const out: Pos[] = [];
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const r = r0 + (r1 - r0) * t;
    out.push({ x: cx + r * Math.cos(a0 + sweep * t), y: cy + r * Math.sin(a0 + sweep * t), z: from.z + (to.z - from.z) * t });
  }
  out.push(to);
  return out;
}
