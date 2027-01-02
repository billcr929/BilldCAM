// The text being typed in the text panel: where new text starts, and turning
// what is typed into outlines and the command that adds them.

import type { TextCommand } from '../core/textCommands';
import type { TextItem, TextSpec } from '../core/model';
import type { Units } from '../core/units';
import type { FontFace } from '../text/font';
import { placeText, sketchInput, textOutline } from '../text/text';

export interface TextDraft {
  /** The text being changed; absent for new text. */
  readonly id?: string;
  readonly spec: TextSpec;
}

const KEY = 'billdcam.text.v1';

/** New text looks like the last text did, and starts centred on 0, 0. */
export function newText(units: Units): TextDraft {
  const start: TextSpec = {
    text: '',
    font: { family: '', style: 'Regular' },
    height: units === 'in' ? 25.4 : 25,
    align: 'center',
    letterSpacing: 0,
    lineSpacing: 1,
    at: { x: 0, y: 0 },
    anchor: { fx: 0.5, fy: 0.5 },
    angle: 0,
  };
  try {
    const last = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<TextSpec> | null;
    const { font, height, align } = last ?? {};
    return {
      spec: {
        ...start,
        ...(typeof font?.family === 'string' && typeof font.style === 'string' && { font: { family: font.family, style: font.style } }),
        ...(typeof height === 'number' && height > 0 && { height }),
        ...((align === 'left' || align === 'center' || align === 'right') && { align }),
      },
    };
  } catch {
    return { spec: start };
  }
}

export function rememberText({ font, height, align }: TextSpec): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ font, height, align }));
  } catch {
    // Only a convenience: the next text starts with the usual settings.
  }
}

export function editText({ id, curves: _, ...spec }: TextItem): TextDraft {
  return { id, spec };
}

export type SetText = Extract<TextCommand, { type: 'setText' }>;

/** The command for some text, with any characters its font lacks. Why it can't be made, as text. */
export function textCommand({ id, spec }: TextDraft, font: FontFace): { cmd: SetText; missing: readonly string[] } | string {
  const out = textOutline(font, spec.text, spec);
  if (typeof out === 'string') return out;
  const placed = placeText(out, [spec.at.x, spec.at.y], spec.anchor, spec.angle);
  return { cmd: { type: 'setText', id, spec, ...sketchInput(placed) }, missing: out.missing };
}
