// Checks what an AI sent against a tool's schema in tools.json before anything
// is done with it. Covers the parts of JSON Schema that file uses.

export interface Schema {
  readonly type?: string | readonly string[];
  readonly enum?: readonly string[];
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly items?: Schema;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly minimum?: number;
  readonly maximum?: number;
}

/** Longest text accepted in any field, and in one that holds a number or an equation. */
const MAX_TEXT = 5000;
const MAX_EQUATION = 200;

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

/** What is wrong with `v`, or null. `path` names the field in the message. */
export function checkArgs(v: unknown, s: Schema, path = 'arguments'): string | null {
  const types = s.type === undefined ? [] : typeof s.type === 'string' ? [s.type] : s.type;
  const t = typeOf(v);
  const fits = types.length === 0 || types.includes(t) || (types.includes('integer') && Number.isInteger(v));
  if (!fits) return `${path} must be ${types.join(' or ')}`;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return `${path} is not a number`;
    if (s.minimum !== undefined && v < s.minimum) return `${path} must be ${s.minimum} or more`;
    if (s.maximum !== undefined && v > s.maximum) return `${path} must be ${s.maximum} or less`;
  }
  if (typeof v === 'string') {
    if (v.length > (types.includes('number') ? MAX_EQUATION : MAX_TEXT)) return `${path} is too long`;
    if (s.enum && !s.enum.includes(v)) return `${path} must be one of: ${s.enum.join(', ')}`;
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) return `${path} needs ${s.minItems} or more entries`;
    if (s.maxItems !== undefined && v.length > s.maxItems) return `${path} can have up to ${s.maxItems} entries`;
    if (s.items) {
      for (const [i, x] of v.entries()) {
        const wrong = checkArgs(x, s.items, `${path}[${i}]`);
        if (wrong) return wrong;
      }
    }
  } else if (t === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of s.required ?? []) if (!Object.hasOwn(o, k)) return `${path} needs ${k}`;
    for (const [k, x] of Object.entries(o)) {
      const p = s.properties && Object.hasOwn(s.properties, k) ? s.properties[k] : undefined;
      if (!p) {
        if (s.additionalProperties === false) return `${path} has no field ${k.slice(0, 40)}; it takes ${Object.keys(s.properties ?? {}).join(', ') || 'nothing'}`;
        continue;
      }
      const wrong = checkArgs(x, p, path === 'arguments' ? k : `${path}.${k}`);
      if (wrong) return wrong;
    }
  }
  return null;
}
