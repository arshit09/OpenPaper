import { useRef, useState } from 'react';
import {
  MousePointer2,
  Hand,
  Frame,
  Square,
  Circle,
  Type,
  PenLine,
  PenTool,
  Scaling,
  Minus,
  MoveUpRight,
  Triangle,
  Star,
  ChevronDown,
  MessageCircle,
  ImagePlus,
  Undo2,
  Redo2,
  Download,
  ChevronLeft,
  Blend,
  Keyboard,
  CirclePause,
  CirclePlay,
  GitBranch,
  PanelTop,
} from 'lucide-react';
import { camera, useEditor, setAnimationsPaused, setState, type Tool } from '../state/store.ts';
import { Menu, type MenuEntry } from '../ui/Menu.tsx';
import { command, redo, undo } from '../sync/session.ts';
import { zoomTo } from './canvas/Canvas.tsx';
import { commandById, runCommand } from './commands.ts';
import { setPrefs, useView } from './view-prefs.ts';
import { Logo } from '../ui/Logo.tsx';
import { insertImageFiles, PLACEABLE_FILES } from './clipboard.ts';
import { MAC } from './shortcuts.ts';
import { bindingLabel } from './hotkeys.ts';

interface ToolButton {
  id: Tool;
  label: string;
  key?: string;
  icon: typeof Frame;
}

/** Tools that share a button: it shows the one used last, and its arrow opens the others. */
const TOOL_GROUPS: ToolButton[][] = [
  [
    { id: 'select', label: 'Move', key: 'V', icon: MousePointer2 },
    { id: 'scale', label: 'Scale', key: 'K', icon: Scaling },
  ],
  [{ id: 'hand', label: 'Hand', key: 'H', icon: Hand }],
  [
    { id: 'frame', label: 'Frame', key: 'F', icon: Frame },
    { id: 'section', label: 'Section', key: 'Shift+S', icon: PanelTop },
  ],
  [
    { id: 'rectangle', label: 'Rectangle', key: 'R', icon: Square },
    { id: 'ellipse', label: 'Ellipse', key: 'O', icon: Circle },
    { id: 'line', label: 'Line', key: 'L', icon: Minus },
    { id: 'arrow', label: 'Arrow', key: 'Shift+L', icon: MoveUpRight },
    { id: 'polygon', label: 'Polygon', icon: Triangle },
    { id: 'star', label: 'Star', icon: Star },
  ],
  [{ id: 'text', label: 'Text', key: 'T', icon: Type }],
  [
    { id: 'pencil', label: 'Pencil', key: 'P', icon: PenLine },
    { id: 'pen', label: 'Pen', key: 'Shift+P', icon: PenTool },
  ],
  [{ id: 'comment', label: 'Comment', key: 'C', icon: MessageCircle }],
];

/** The tools an older version on screen still allows. */
const LOOKING: ReadonlySet<Tool> = new Set<Tool>(['select', 'hand']);
const keyOf = (t: ToolButton) => (t.key ? bindingLabel(t.key, MAC) : undefined);

function ToolGroup({ tools, readOnly }: { tools: ToolButton[]; readOnly: boolean }) {
  const tool = useEditor((s) => s.tool);
  const [last, setLast] = useState(tools[0]!);
  const [open, setOpen] = useState<DOMRect | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const current = tools.find((t) => t.id === tool);
  const shown = current ?? last;
  if (current && current !== last) setLast(current);
  const off = readOnly && !tools.some((t) => LOOKING.has(t.id));
  const show = () => setOpen(open ? null : box.current!.getBoundingClientRect());
  return (
    <div
      ref={box}
      className="op-tool-group"
      onContextMenu={(e) => {
        e.preventDefault();
        if (tools.length > 1 && !off) show();
      }}
    >
      <button className={`op-icon-btn${current ? ' active' : ''}`} title={`${shown.label}${shown.key ? ` (${keyOf(shown)})` : ''}`} disabled={off} onClick={() => setState({ tool: readOnly && !LOOKING.has(shown.id) ? 'select' : shown.id })}>
        <shown.icon size={16} />
      </button>
      {tools.length > 1 && (
        <button className="op-tool-more" aria-label={`More: ${tools.map((t) => t.label).join(', ')}`} aria-haspopup="menu" aria-expanded={!!open} disabled={off || readOnly} onClick={show}>
          <ChevronDown size={10} />
        </button>
      )}
      {open && (
        <Menu
          label="Tools"
          anchor={{ x: open.left, y: open.bottom + 6 }}
          entries={tools.map((t) => ({ id: t.id, label: t.label, keys: keyOf(t), checked: tool === t.id, run: () => setState({ tool: t.id }) }))}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

/** Zoom level, what is drawn over the canvas, and how far the arrow keys go. */
function ViewMenu({ below, onClose }: { below: DOMRect; onClose: () => void }) {
  const v = useView();
  const commentsHidden = useEditor((s) => s.commentsHidden);
  const item = (id: string, label?: string, checked?: boolean): MenuEntry => {
    const c = commandById(id)!;
    return { id, label: label ?? c.label, keys: c.keys, checked, run: () => runCommand(c) };
  };
  const step = (pref: 'nudge' | 'bigNudge', label: string) => (
    <label title={label}>
      <span className="op-label">{label}</span>
      <input
        className="op-input"
        type="number"
        min={0.1}
        step="any"
        defaultValue={v[pref]}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (n > 0 && n <= 1000) setPrefs({ [pref]: n });
        }}
      />
    </label>
  );
  return (
    <Menu
      label="View"
      anchor={{ below }}
      onClose={onClose}
      entries={[
        item('zoom-in'),
        item('zoom-out'),
        item('zoom-50', '50%'),
        item('zoom-100', '100%'),
        item('zoom-200', '200%'),
        item('zoom-fit'),
        item('zoom-selection'),
        'separator',
        item('snap', 'Snap to layers and guides', v.snap),
        item('rulers', 'Rulers and guides', v.rulers),
        item('layout-guides', 'Layout guides', v.layoutGuides),
        item('pixel-grid', 'Pixel grid (from 800%)', v.pixelGrid),
        item('outlines', 'Outlines', v.outlines),
        item('toggle-comments', 'Comments', !commentsHidden),
        'separator',
        item('present', 'Present'),
        item('toggle-ui', 'Hide panels and toolbar'),
      ]}
      footer={
        <div className="op-nudge">
          {step('nudge', 'Arrow keys')}
          {step('bigNudge', 'With Shift')}
        </div>
      }
    >
      <div className="op-menu-field">
        <input
          className="op-input"
          aria-label="Zoom"
          autoFocus
          defaultValue={`${Math.round(camera().zoom * 100)}%`}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            const n = parseFloat(e.currentTarget.value);
            if (n > 0) zoomTo(n / 100);
            onClose();
          }}
        />
      </div>
    </Menu>
  );
}

export function TopBar() {
  // Only the name: the whole document changes with every edit.
  const fileName = useEditor((s) => s.doc?.name ?? '');
  const [viewMenu, setViewMenu] = useState<DOMRect | null>(null);
  const showShaders = useEditor((s) => s.showShaders);
  const agents = useEditor((s) => s.agents);
  const zoom = useEditor((s) => (s.pageId && s.cameras[s.pageId]?.zoom) || 1);
  const connection = useEditor((s) => s.connection);
  const paused = useEditor((s) => s.animationsPaused);
  // An older version on screen can be looked through, not changed.
  const readOnly = useEditor((s) => !!s.preview);
  const vcs = useEditor((s) => (s.vcs?.tracked ? s.vcs : null));
  const vcsChanges = vcs?.changes?.length ?? 0;
  const [editingName, setEditingName] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);

  return (
    <div className="op-topbar">
      <div className="left">
        <a href="#/" className="op-icon-btn" title="All files">
          <ChevronLeft size={16} />
        </a>
        <Logo withText={false} size={20} />
        {editingName ? (
          <input
            className="op-input"
            autoFocus
            defaultValue={fileName}
            onBlur={(e) => {
              setEditingName(false);
              const name = e.currentTarget.value.trim();
              if (name && name !== fileName) void command({ type: 'renameFile', name });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') setEditingName(false);
            }}
          />
        ) : (
          <button className="op-btn op-filename" onDoubleClick={() => !readOnly && setEditingName(true)} title={readOnly ? fileName : `${fileName}\nDouble-click to rename`}>
            <span>{fileName}</span>
          </button>
        )}
        {vcs && (
          <button
            className="op-btn op-branch-chip"
            title={`On branch ${vcs.branch ?? '(no branch)'}${vcsChanges ? `, ${vcsChanges} change${vcsChanges === 1 ? '' : 's'} not committed` : ''}\nOpen version control`}
            onClick={() => setState({ rightTab: 'version', panelsCollapsed: false })}
          >
            <GitBranch size={13} />
            <span>{vcs.branch ?? 'detached'}</span>
            {vcsChanges > 0 && <span className="op-branch-dot" aria-label="Changes not committed" />}
          </button>
        )}
        {connection !== 'open' && (
          <span className="op-badge" style={{ color: 'var(--op-danger)', flexShrink: 0 }}>
            Reconnecting…
          </span>
        )}
      </div>

      <div className="op-toolbar">
        {TOOL_GROUPS.map((tools) => (
          <ToolGroup key={tools[0]!.id} tools={tools} readOnly={readOnly} />
        ))}
        <button className={`op-icon-btn${showShaders ? ' active' : ''}`} title="Shaders (S)" disabled={readOnly} onClick={() => setState({ showShaders: !showShaders })}>
          <Blend size={16} />
        </button>
        {/* A button, not a <label> around the input: labels can't take keyboard focus. */}
        <button className="op-icon-btn" title={`Image (${bindingLabel('Mod+Shift+K', MAC)})`} disabled={readOnly} onClick={() => imageInput.current?.click()}>
          <ImagePlus size={16} />
        </button>
        <input
          ref={imageInput}
          type="file"
          accept={PLACEABLE_FILES}
          multiple
          hidden
          onChange={(e) => {
            if (e.currentTarget.files?.length) void insertImageFiles([...e.currentTarget.files]);
            e.currentTarget.value = '';
          }}
        />
      </div>

      <div className="right">
        {agents.length > 0 && (
          <div className="op-avatars">
            {agents.slice(0, MAX_AVATARS).map((a) => (
              <span
                key={a.sessionId}
                className="op-avatar"
                title={`${a.name}${a.lastTool ? ` — ${a.lastTool.replace(/_/g, ' ')}` : ''}`}
                style={{ background: a.color }}
              >
                {initials(a.name)}
              </span>
            ))}
            {agents.length > MAX_AVATARS && (
              <span className="op-avatar" title={agents.slice(MAX_AVATARS).map((a) => a.name).join(', ')} style={{ background: 'var(--op-text-3)' }}>
                +{agents.length - MAX_AVATARS}
              </span>
            )}
          </div>
        )}
        <button className="op-icon-btn op-topbar-optional" title={`Undo (${bindingLabel('Mod+Z', MAC)})`} disabled={readOnly} onClick={() => void undo()}>
          <Undo2 size={16} />
        </button>
        <button className="op-icon-btn op-topbar-optional" title={`Redo (${bindingLabel('Mod+Shift+Z', MAC)})`} disabled={readOnly} onClick={() => void redo()}>
          <Redo2 size={16} />
        </button>
        <button className="op-btn op-topbar-optional" title="Zoom and view settings" aria-haspopup="menu" aria-expanded={!!viewMenu} onClick={(e) => setViewMenu(viewMenu ? null : e.currentTarget.getBoundingClientRect())}>
          <span className="op-zoom">{Math.round(zoom * 100)}%</span>
        </button>
        {viewMenu && <ViewMenu below={viewMenu} onClose={() => setViewMenu(null)} />}
        <button
          className={`op-icon-btn${paused ? ' active' : ''}`}
          title={`${paused ? 'Play animations' : 'Pause animations'} (${bindingLabel('Alt+P', MAC)})\nShift+click or ${bindingLabel('Alt+Shift+P', MAC)} to replay`}
          aria-pressed={paused}
          onClick={(e) => (e.shiftKey && !paused ? setAnimationsPaused(false) : setAnimationsPaused(!paused))}
        >
          {paused ? <CirclePlay size={16} /> : <CirclePause size={16} />}
        </button>
        <button className="op-icon-btn" title={readOnly ? 'Export works on the current version: go back to it first' : 'Export'} disabled={readOnly} onClick={() => setState({ showExport: true })}>
          <Download size={16} />
        </button>
        <button className="op-icon-btn op-topbar-optional" title={`Keyboard shortcuts (${bindingLabel('Mod+/', MAC)})`} onClick={() => setState({ showShortcuts: true })}>
          <Keyboard size={16} />
        </button>
      </div>
    </div>
  );
}

const MAX_AVATARS = 3;

/** "Claude Code" → "CC", "Cursor" → "C": tells agents apart when their names share a first letter. */
function initials(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0]?.[0] ?? '?')).toUpperCase();
}
