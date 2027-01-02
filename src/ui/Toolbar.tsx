import { useContext, useRef, useState } from 'react';
import { Icon, type IconName } from './icons';
import { SectionsContext, type SectionId, type Sections } from './sections';
import { useDismiss } from './useDismiss';

export type ViewMode = '2d' | '3d';

export interface Tool {
  id: string;
  /** Single key that picks the tool. */
  key?: string;
  label: string;
  icon: IconName;
  /** The full name, where the label is short for it. */
  title?: string;
  /** Shown only with these sections. */
  sections?: readonly SectionId[];
}

const SELECT: Tool = { id: 'select', key: 'S', label: 'Select', icon: 'select' };

export interface ToolGroup {
  id: string;
  label: string;
  /** How many of its tools stand on the bar; all of them are in its drop-down. */
  pinned: number;
  tools: readonly Tool[];
}

export const GROUPS: readonly ToolGroup[] = [
  {
    id: 'draw',
    label: 'Draw',
    pinned: 5,
    tools: [
      { id: 'line', key: 'L', label: 'Line', icon: 'line' },
      { id: 'arc', key: 'A', label: 'Arc', icon: 'arc' },
      { id: 'circle', key: 'C', label: 'Circle', icon: 'circle' },
      { id: 'rect', key: 'R', label: 'Rectangle', icon: 'rect' },
      { id: 'poly', key: 'P', label: 'Polygon', icon: 'poly' },
      { id: 'curve', key: 'U', label: 'Curve', icon: 'curve' },
      { id: 'text', key: 'T', label: 'Text', icon: 'text', sections: ['text'] },
    ],
  },
  {
    id: 'edit',
    label: 'Edit',
    pinned: 4,
    tools: [
      { id: 'nodes', key: 'N', label: 'Nodes', icon: 'nodes', sections: ['nodes'] },
      { id: 'trim', key: 'X', label: 'Trim', icon: 'trim', sections: ['trim'] },
      { id: 'fil', key: 'F', label: 'Fillet', icon: 'fil', sections: ['dimensions'] },
      { id: 'off', key: 'O', label: 'Offset', icon: 'off' },
      { id: 'pat', label: 'Pattern', icon: 'pat', sections: ['patterns'] },
      { id: 'close', label: 'Close shapes', icon: 'closeShape', sections: ['nodes'] },
    ],
  },
  {
    id: 'size',
    label: 'Size',
    pinned: 2,
    tools: [
      { id: 'dim', key: 'D', label: 'Dimension', icon: 'dim', sections: ['dimensions'] },
      { id: 'con', key: 'K', label: 'Constrain', icon: 'con', sections: ['dimensions'] },
      { id: 'table', label: 'Parameters', icon: 'table', sections: ['variables'] },
    ],
  },
  {
    id: 'build',
    label: 'Build',
    pinned: 3,
    tools: [
      { id: 'ext', label: 'Extrude', icon: 'ext' },
      { id: 'cut', label: 'Cut', icon: 'cut' },
      { id: 'carve', label: 'Carve', icon: 'carve' },
    ],
  },
  {
    id: 'insert',
    label: 'Insert',
    pinned: 2,
    tools: [
      { id: 'importFile', label: 'SVG, DXF', title: 'Import SVG or DXF', icon: 'importFile' },
      { id: 'trace', label: 'Trace picture', icon: 'picture', sections: ['trace'] },
      { id: 'stl', label: 'STL model', title: 'Import STL', icon: 'stl', sections: ['relief'] },
      { id: 'fusion', label: 'Fusion', title: 'Import from Fusion', icon: 'fusion', sections: ['fusion'] },
    ],
  },
  {
    id: 'toolpath',
    label: 'Toolpath',
    pinned: 3,
    tools: [
      { id: 'pocket', label: 'Pocket', icon: 'pocket', sections: ['vectors'] },
      { id: 'profileOutside', label: 'Profile', title: 'Profile outside', icon: 'profileOutside', sections: ['vectors'] },
      { id: 'vcarve', label: 'V-carve', icon: 'vcarve', sections: ['vectors', 'vcarve'] },
      { id: 'profileInside', label: 'Profile inside', icon: 'profileInside', sections: ['vectors'] },
      { id: 'inlay', label: 'Inlay', icon: 'inlay', sections: ['inlays'] },
      { id: 'relief3dRough', label: '3D rough', icon: 'rough', sections: ['relief'] },
      { id: 'relief3dFinish', label: '3D finish', icon: 'finish', sections: ['relief'] },
      { id: 'nest', label: 'Nest', icon: 'nest', sections: ['nesting'] },
    ],
  },
];

/** Every tool, in the order of the bar. */
export const TOOLS: readonly Tool[] = [SELECT, ...GROUPS.flatMap((g) => g.tools)];

export const toolShown = (t: Tool, sections: Sections): boolean => (t.sections ?? []).every((s) => sections.has(s));

/** The groups with what can be used now; a group with nothing in it goes. */
export const shownGroups = (sections: Sections): ToolGroup[] =>
  GROUPS.map((g) => ({ ...g, tools: g.tools.filter((t) => toolShown(t, sections)) })).filter((g) => g.tools.length > 0);

export function ViewSwitch({ view, onView }: { view: ViewMode; onView(view: ViewMode): void }) {
  return (
    <div className="seg-group big" role="group" aria-label="View">
      {(['2d', '3d'] as const).map((v) => (
        <button key={v} className={'seg' + (view === v ? ' on' : '')} aria-pressed={view === v} onClick={() => onView(v)}>
          {v.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

interface Props {
  /** The tools in use. */
  active: ReadonlySet<string>;
  onTool(id: string): void;
  view: ViewMode;
  onView(view: ViewMode): void;
}

export function Toolbar({ active, onTool, view, onView }: Props) {
  const groups = shownGroups(useContext(SectionsContext));
  const [open, setOpen] = useState<string | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  useDismiss(open !== null, bar, () => setOpen(null));
  const hint = (t: Tool) => (t.title ?? t.label) + (t.key ? ` (${t.key})` : '');
  const pick = (id: string) => {
    setOpen(null);
    onTool(id);
  };
  const button = (t: Tool) => (
    <button key={t.id} className={'tb' + (active.has(t.id) ? ' on' : '')} aria-pressed={active.has(t.id)} title={hint(t)} onClick={() => pick(t.id)}>
      <Icon name={t.icon} size={20} width={1.7} />
      <span>{t.label}</span>
    </button>
  );
  return (
    <div className="toolbar" role="toolbar" aria-label="Tools" ref={bar}>
      {button(SELECT)}
      {groups.map((g) => (
        <div key={g.id} className="tool-group">
          <div className="tool-row">{g.tools.slice(0, g.pinned).map(button)}</div>
          <button
            // Lit while the tool in use is one that only the drop-down has.
            className={'tool-head' + (open === g.id ? ' open' : '') + (g.tools.slice(g.pinned).some((t) => active.has(t.id)) ? ' on' : '')}
            aria-label={`${g.label} tools`}
            aria-haspopup="menu"
            aria-expanded={open === g.id}
            onClick={() => setOpen(open === g.id ? null : g.id)}
            onMouseEnter={() => open !== null && setOpen(g.id)}
          >
            {g.label} ▾
          </button>
          {open === g.id && (
            <div className="menu tool-menu" role="menu" aria-label={`${g.label} tools`}>
              {g.tools.map((t) => (
                <button key={t.id} className={'menu-item' + (active.has(t.id) ? ' on' : '')} role="menuitem" onClick={() => pick(t.id)}>
                  <Icon name={t.icon} size={18} width={1.7} />
                  <span className="label">{t.title ?? t.label}</span>
                  <span className="shortcut">{t.key}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
      <div className="grow" />
      <ViewSwitch view={view} onView={onView} />
    </div>
  );
}
