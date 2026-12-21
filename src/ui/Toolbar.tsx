import { Icon, type IconName } from './icons';

export type ViewMode = '2d' | '3d';

export interface Tool {
  id: string;
  label: string;
  icon: IconName;
  /** Draw a divider before this tool. */
  group?: boolean;
}

// Drawing and modelling tools arrive in stages 3 and 4; until then they are shown but off.
export const TOOLS: Tool[] = [
  { id: 'select', label: 'Select', icon: 'select' },
  { id: 'line', label: 'Line', icon: 'line', group: true },
  { id: 'arc', label: 'Arc', icon: 'arc' },
  { id: 'circle', label: 'Circle', icon: 'circle' },
  { id: 'rect', label: 'Rectangle', icon: 'rect' },
  { id: 'poly', label: 'Polygon', icon: 'poly' },
  { id: 'curve', label: 'Curve', icon: 'curve' },
  { id: 'text', label: 'Text', icon: 'text' },
  { id: 'dim', label: 'Dimension', icon: 'dim', group: true },
  { id: 'con', label: 'Constrain', icon: 'con' },
  { id: 'off', label: 'Offset', icon: 'off' },
  { id: 'fil', label: 'Fillet', icon: 'fil' },
  { id: 'trim', label: 'Trim', icon: 'trim' },
  { id: 'ext', label: 'Extrude', icon: 'ext', group: true },
  { id: 'cut', label: 'Cut', icon: 'cut' },
  { id: 'carve', label: 'Carve', icon: 'carve' },
];

export const ENABLED_TOOLS = new Set(['select']);

interface Props {
  tool: string;
  view: ViewMode;
  camOpen: boolean;
  onView(view: ViewMode): void;
  onToggleCam(): void;
}

export function Toolbar({ tool, view, camOpen, onView, onToggleCam }: Props) {
  return (
    <div className="toolbar" role="toolbar" aria-label="Tools">
      {TOOLS.map((t) => (
        <span key={t.id} className="tool-slot">
          {t.group && <span className="tool-sep" />}
          <button className={'tb' + (tool === t.id ? ' on' : '')} disabled={!ENABLED_TOOLS.has(t.id)} aria-pressed={tool === t.id}>
            <Icon name={t.icon} size={20} width={1.7} />
            <span>{t.label}</span>
          </button>
        </span>
      ))}
      <div className="grow" />
      <div className="seg-group big" role="group" aria-label="View">
        <button className={'seg' + (view === '2d' ? ' on' : '')} aria-pressed={view === '2d'} onClick={() => onView('2d')}>
          2D
        </button>
        <button className={'seg' + (view === '3d' ? ' on' : '')} aria-pressed={view === '3d'} onClick={() => onView('3d')}>
          3D
        </button>
      </div>
      <button className={'btn cam-toggle' + (camOpen ? ' pri' : '')} aria-pressed={camOpen} onClick={onToggleCam}>
        <Icon name="cam" size={16} />
        CAM
      </button>
    </div>
  );
}
