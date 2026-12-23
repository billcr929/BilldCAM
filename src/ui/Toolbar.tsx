import { Icon, type IconName } from './icons';

export type ViewMode = '2d' | '3d';

export interface Tool {
  id: string;
  /** Single key that picks the tool. */
  key?: string;
  label: string;
  icon: IconName;
  /** Draw a divider before this tool. */
  group?: boolean;
}

// Tools not built yet are shown but off; they arrive in later stages.
export const TOOLS: Tool[] = [
  { id: 'select', key: 'S', label: 'Select', icon: 'select' },
  { id: 'nodes', key: 'N', label: 'Nodes', icon: 'nodes' },
  { id: 'line', key: 'L', label: 'Line', icon: 'line', group: true },
  { id: 'arc', key: 'A', label: 'Arc', icon: 'arc' },
  { id: 'circle', key: 'C', label: 'Circle', icon: 'circle' },
  { id: 'rect', key: 'R', label: 'Rectangle', icon: 'rect' },
  { id: 'poly', key: 'P', label: 'Polygon', icon: 'poly' },
  { id: 'curve', key: 'U', label: 'Curve', icon: 'curve' },
  { id: 'text', key: 'T', label: 'Text', icon: 'text' },
  { id: 'dim', key: 'D', label: 'Dimension', icon: 'dim', group: true },
  { id: 'con', key: 'K', label: 'Constrain', icon: 'con' },
  { id: 'off', key: 'O', label: 'Offset', icon: 'off' },
  { id: 'fil', key: 'F', label: 'Fillet', icon: 'fil' },
  { id: 'trim', key: 'X', label: 'Trim', icon: 'trim' },
  { id: 'pat', label: 'Pattern', icon: 'pat' },
  { id: 'ext', label: 'Extrude', icon: 'ext', group: true },
  { id: 'cut', label: 'Cut', icon: 'cut' },
  { id: 'carve', label: 'Carve', icon: 'carve' },
  { id: 'nest', label: 'Nest', icon: 'nest', group: true },
];

export const ENABLED_TOOLS = new Set(['select', 'nodes', 'line', 'arc', 'circle', 'rect', 'poly', 'curve', 'text', 'dim', 'con', 'off', 'fil', 'trim', 'pat', 'ext', 'cut', 'carve', 'nest']);

interface Props {
  tool: string;
  view: ViewMode;
  onTool(id: string): void;
  camOpen: boolean;
  onView(view: ViewMode): void;
  onToggleCam(): void;
}

export function Toolbar({ tool, view, camOpen, onTool, onView, onToggleCam }: Props) {
  return (
    <div className="toolbar" role="toolbar" aria-label="Tools">
      {TOOLS.map((t) => (
        <span key={t.id} className="tool-slot">
          {t.group && <span className="tool-sep" />}
          <button
            className={'tb' + (tool === t.id ? ' on' : '')}
            disabled={!ENABLED_TOOLS.has(t.id)}
            aria-pressed={tool === t.id}
            title={t.key ? `${t.label} (${t.key})` : t.label}
            onClick={() => onTool(t.id)}
          >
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
