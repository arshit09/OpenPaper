import { useEffect } from 'react';
import { useEditor, setState, getState } from '../state/store.ts';
import { Canvas } from './canvas/Canvas.tsx';
import { VectorBar } from './canvas/VectorOverlay.tsx';
import { TopBar } from './TopBar.tsx';
import { LeftPanel } from './panels/LeftPanel.tsx';
import { RightPanel } from './panels/RightPanel.tsx';
import { displayName } from '@openpaper/core';
import { bindingLabel } from './hotkeys.ts';
import { MAC, useShortcuts } from './shortcuts.ts';
import { useClipboard } from './clipboard.ts';
import { ExportDialog } from './panels/ExportDialog.tsx';
import { AgentDock } from './AgentDock.tsx';
import { ShaderPicker } from './shaders/ShaderPicker.tsx';
import { FigmaTokenDialog } from './figma/FigmaTokenDialog.tsx';
import { persistShaderFrames } from './shaders/ShaderInspector.tsx';
import { ShortcutsDialog } from './ShortcutsDialog.tsx';
import { VersionBanner } from './VersionBanner.tsx';
import { FileLoader } from './FileLoader.tsx';
import { refreshVcs } from '../sync/session.ts';
import { ContextMenu } from './ContextMenu.tsx';
import { FindPanel } from './FindPanel.tsx';
import { LayerDialogs } from './LayerDialogs.tsx';
import { Present } from './Present.tsx';
import { QuickActions } from './QuickActions.tsx';
import { stopPresenting } from './present-actions.ts';
import { toggleFocus } from './view-actions.ts';
import { getView, resetView, setView, useView } from './view-prefs.ts';
import '../styles/tools.css';

function AgentOpenedBanner() {
  const opened = useEditor((s) => s.agentOpened);
  const resources = useEditor((s) => s.resources);
  if (!opened) return null;
  const name = resources.find((r) => r.id === opened.fileId)?.name ?? 'another file';
  return (
    <div className="op-banner" role="status">
      <span title={`${opened.agentName} is working in “${name}”`}>
        <b>{opened.agentName}</b> is working in “{name}”
      </span>
      <button
        className="op-btn primary"
        onClick={() => {
          location.hash = `#/file/${opened.fileId}${opened.pageId ? `/${opened.pageId}` : ''}`;
          setState({ agentOpened: null });
        }}
      >
        Open
      </button>
      <button className="op-btn" onClick={() => setState({ agentOpened: null })}>
        Dismiss
      </button>
    </div>
  );
}

/** Says why most of the design is gone, with the way back. */
function FocusNote() {
  const focus = useView((v) => v.focus);
  const name = useEditor((s) => (focus?.length === 1 && s.doc?.nodes[focus[0]!] ? displayName(s.doc.nodes[focus[0]!]!) : null));
  if (!focus) return null;
  return (
    <div className="op-focus-note" role="status" data-op-overlay-ui>
      <span className="op-truncate">Focused on {name ?? `${focus.length} layers`}</span>
      <button className="op-btn compact" title={bindingLabel('Alt+F', MAC)} onClick={toggleFocus}>
        Show all
      </button>
    </div>
  );
}

export function EditorView() {
  // Only what the shell needs: selecting the document itself would re-render every panel on each patch.
  const docId = useEditor((s) => s.doc?.id);
  const docName = useEditor((s) => s.doc?.name);
  const showExport = useEditor((s) => s.showExport);
  const previewing = useEditor((s) => !!s.preview);
  const vcsEpoch = useEditor((s) => s.vcsEpoch);
  const viewClass = useEditor((s) => `${s.uiHidden ? ' op-ui-hidden' : ''}${s.panelsCollapsed ? ' op-panels-collapsed' : ''}${s.preview ? ' op-readonly' : ''}`);
  useShortcuts();
  useClipboard();

  const pageId = useEditor((s) => s.pageId);
  // Another page: what was picked out of this one means nothing there.
  useEffect(
    () => () => {
      stopPresenting();
      if (getView().focus || getView().guide) setView({ focus: null, guide: null });
    },
    [pageId]
  );
  useEffect(() => resetView, [docId]);

  // Animated shaders resume where they were when the file is opened again.
  useEffect(() => {
    if (!docId) return;
    window.addEventListener('pagehide', persistShaderFrames);
    return () => {
      window.removeEventListener('pagehide', persistShaderFrames);
      persistShaderFrames();
    };
  }, [docId]);

  // Version control: edits reach the design's folder a moment after they're made, so the count of
  // changes on the tab follows the server's word that something changed.
  useEffect(() => {
    if (!docId) return;
    const timer = setTimeout(() => void refreshVcs().catch(() => {}), vcsEpoch ? 300 : 0);
    return () => clearTimeout(timer);
  }, [docId, vcsEpoch]);

  // Git work done elsewhere in the design's repository (a commit or a new branch in a code editor) shows
  // when the window is back in front.
  useEffect(() => {
    if (!docId) return;
    const back = () => {
      if (getState().vcs?.tracked) void refreshVcs().catch(() => {});
    };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [docId]);

  useEffect(() => {
    if (docName !== undefined) document.title = `${docName} — OpenPaper`;
    return () => {
      document.title = 'OpenPaper';
    };
  }, [docName]);

  return (
    <>
      {docId ? (
        <div className={`op-app${viewClass}`}>
          <TopBar />
          <div className="op-main">
            <LeftPanel />
            <div style={{ position: 'relative', minWidth: 0, minHeight: 0, display: 'grid' }}>
              <Canvas />
              <AgentOpenedBanner />
              <VersionBanner />
              <ShaderPicker />
              <FindPanel />
              <FocusNote />
              <VectorBar />
              {/* The agent works on the current version, not an older one on screen. */}
              {!previewing && <AgentDock />}
            </div>
            <RightPanel />
          </div>
          {showExport && <ExportDialog />}
          <FigmaTokenDialog />
          <ShortcutsDialog />
          <LayerDialogs />
          <QuickActions />
          <ContextMenu />
          <Present />
        </div>
      ) : null}
      {/* Over the editor while a file opens; in the same place either way, so the mark never restarts. */}
      <FileLoader />
    </>
  );
}
