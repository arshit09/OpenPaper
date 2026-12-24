import { memo, useMemo, useSyncExternalStore } from 'react';
import { Component, Diamond } from 'lucide-react';
import { displayName, type AgentPresence } from '@openpaper/core';
import { useEditor, getState, picksLayers, setState } from '../../state/store.ts';
import { setView, useView } from '../view-prefs.ts';
import { onCanvas, worldToScreen, type Rect } from './geometry.ts';
import { getGestureView, pressNode, subscribeGesture } from './interactions.ts';
import { GestureOverlay } from './GestureOverlay.tsx';
import { useVectorView, VectorOverlay } from './VectorOverlay.tsx';
import { SelectionBox } from './SelectionBox.tsx';
import { useScreenRects } from './screen-rects.ts';
import { LiveCursors, LiveLayer } from './LiveLayer.tsx';
import { SelectionPrompt } from './SelectionPrompt.tsx';
import { renameNode } from '../actions.ts';
import { componentKind } from '../component-actions.ts';

/** "Agent is working here": shares the artboard's label row and shrinks to its dots before the name does. */
function AgentChip({ agent, first }: { agent: AgentPresence; first: boolean }) {
  return (
    <div className="op-live-chip" style={{ marginLeft: first ? 'auto' : 0, ['--c' as string]: agent.color } as React.CSSProperties}>
      <span className="op-live-dots">
        <i />
        <i />
        <i />
      </span>
      <span className="op-live-chip-name">{agent.name}</span>
    </div>
  );
}

function AgentRing({ agent, rect, inset }: { agent: AgentPresence; rect: Rect; inset: number }) {
  return (
    <div
      className="op-live-ring"
      style={
        {
          left: rect.x - inset,
          top: rect.y - inset,
          width: rect.width + inset * 2,
          height: rect.height + inset * 2,
          ['--c' as string]: agent.color,
        } as React.CSSProperties
      }
    />
  );
}

/** Memoized: it re-renders from its own subscriptions and rect tracking, not with every Canvas render (each pan frame). */
export const Overlay = memo(function Overlay() {
  const selection = useEditor((s) => s.selection);
  const hoverId = useEditor((s) => s.hoverId);
  const agents = useEditor((s) => s.agents);
  const tool = useEditor((s) => s.tool);
  const zoom = useEditor((s) => (s.pageId && s.cameras[s.pageId]?.zoom) || 1);
  const doc = useEditor((s) => s.doc);
  const pageId = useEditor((s) => s.pageId);
  const topLevel = useMemo(() => {
    const page = doc && pageId ? doc.pages[pageId] : undefined;
    return page ? onCanvas(doc!, doc!.nodes[page.rootId]?.children ?? []) : [];
  }, [doc, pageId]);
  const commentsHidden = useEditor((s) => s.commentsHidden);
  const gesture = useSyncExternalStore(subscribeGesture, getGestureView);
  const focus = useView((v) => v.focus);
  const points = !!useVectorView();

  const agentBoards = agents.flatMap((a) => a.workingOn.map((id) => ({ a, id })));
  const boardAgents = new Map<string, AgentPresence[]>();
  for (const { a, id } of agentBoards) boardAgents.set(id, [...(boardAgents.get(id) ?? []), a]);
  const threads =
    !doc || commentsHidden ? [] : Object.values(doc.comments).filter((t) => !t.deletedAt && t.pageId === pageId && t.status === 'open');
  const anchors = threads.map((t) => t.nodeId).filter((id) => doc!.nodes[id] && doc!.nodes[id]!.component !== 'PageRoot');
  const tracked = [...new Set([...selection, ...(hoverId ? [hoverId] : []), ...topLevel, ...agentBoards.map((x) => x.id), ...anchors])];
  const rects = useScreenRects(tracked);
  if (!doc) return null;

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
      {/* Agent edits playing back: build outlines, fading deletions */}
      <LiveLayer />

      {/* Names of artboards and sections, with the chip of any agent working on the artboard at the right end */}
      {topLevel.map((id) => {
        const node = doc.nodes[id];
        const r = rects[id];
        if (!node || !r || node.component !== 'Frame' || r.width < 24 || (focus && !focus.includes(id))) return null;
        const selected = selection.includes(id);
        const working = r.width >= 48 ? boardAgents.get(id) : undefined;
        const section = !!node.isSection;
        const kind = componentKind(doc, node);
        const Icon = kind === 'component' ? Component : Diamond;
        return (
          <div
            key={`label-${id}`}
            style={{ position: 'absolute', left: r.x, top: r.y - (section ? 24 : 20), width: Math.max(kind ? 90 : 40, r.width), height: 18, display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <div
              data-op-overlay-ui
              className={section ? 'op-section-name' : undefined}
              title={displayName(node)}
              onPointerDown={(e) => {
                if (e.button !== 0 || !picksLayers(tool)) return;
                e.stopPropagation();
                pressNode(e.nativeEvent, id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!selected) setState({ selection: [id] });
                setView({ menu: { x: e.clientX, y: e.clientY, world: null } });
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                void renameNode(node, section ? 'Rename section' : 'Rename artboard');
              }}
              style={{
                flex: '0 1 auto',
                minWidth: 0,
                height: 18,
                lineHeight: '18px',
                fontSize: 11,
                color: selected ? 'var(--op-selection-text)' : 'var(--op-text-2)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                pointerEvents: 'auto',
                cursor: 'default',
                userSelect: 'none',
              }}
            >
              {kind && <Icon size={11} style={{ verticalAlign: -1.5, marginRight: 4 }} />}
              {displayName(node)}
            </div>
            {working?.map((a, i) => <AgentChip key={a.sessionId} agent={a} first={i === 0} />)}
          </div>
        );
      })}

      {/* Agent working indicators */}
      {agentBoards.map(({ a, id }) => {
        const r = rects[id];
        const inset = 3 + (boardAgents.get(id)?.indexOf(a) ?? 0) * 4;
        return r ? <AgentRing key={`agent-${a.sessionId}-${id}`} agent={a} rect={r} inset={inset} /> : null;
      })}

      {/* Hover */}
      {hoverId && !selection.includes(hoverId) && rects[hoverId] && (
        <div
          style={{
            position: 'absolute',
            left: rects[hoverId]!.x,
            top: rects[hoverId]!.y,
            width: rects[hoverId]!.width,
            height: rects[hoverId]!.height,
            outline: '1px solid var(--op-selection)',
          }}
        />
      )}

      {points ? <VectorOverlay /> : <SelectionBox rects={rects} />}

      {/* Gesture visuals */}
      {gesture.marquee && <ScreenRect world={gesture.marquee} style={{ background: 'rgba(13,153,255,0.08)', outline: '1px solid var(--op-selection)' }} />}
      {gesture.draw && <ScreenRect world={gesture.draw} style={{ outline: '1.5px dashed var(--op-selection)' }} />}
      {gesture.dropLine && <DropLine line={gesture.dropLine} />}
      {gesture.pencil && <PencilPreview points={gesture.pencil} zoom={zoom} />}
      <GestureOverlay />

      {/* Comment pins */}
      {threads.map((t) => {
        const anchor = doc.nodes[t.nodeId];
        const base = anchor && anchor.component !== 'PageRoot' ? rects[t.nodeId] : null;
        const pos = base
          ? { x: base.x + t.xOffset * zoom, y: base.y + t.yOffset * zoom }
          : worldToScreen({ x: t.xOffset, y: t.yOffset });
        return (
          <button
            key={t.id}
            data-op-overlay-ui
            title={t.messages[0]?.text}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setState({ rightTab: 'comments', focusedThreadId: t.id })}
            style={{
              position: 'absolute',
              left: pos.x,
              top: pos.y - 28,
              width: 28,
              height: 28,
              borderRadius: '14px 14px 14px 2px',
              border: '2px solid #fff',
              background: getState().focusedThreadId === t.id ? 'var(--op-selection)' : '#1a1a1a',
              color: '#fff',
              fontSize: 11,
              fontWeight: 700,
              pointerEvents: 'auto',
              cursor: 'pointer',
              boxShadow: 'var(--op-shadow)',
            }}
          >
            {t.messages.filter((m) => !m.deletedAt).length}
          </button>
        );
      })}

      <LiveCursors />

      {/* Ask the agent about the selection (on top of pins and cursors) */}
      {!gesture.marquee && !points && <SelectionPrompt rects={rects} />}
    </div>
  );
});

function ScreenRect({ world, style }: { world: Rect; style: React.CSSProperties }) {
  const tl = worldToScreen({ x: world.x, y: world.y });
  const br = worldToScreen({ x: world.x + world.width, y: world.y + world.height });
  return <div style={{ position: 'absolute', left: tl.x, top: tl.y, width: br.x - tl.x, height: br.y - tl.y, ...style }} />;
}

function DropLine({ line }: { line: { x1: number; y1: number; x2: number; y2: number } }) {
  const a = worldToScreen({ x: line.x1, y: line.y1 });
  const b = worldToScreen({ x: line.x2, y: line.y2 });
  return (
    <div
      style={{
        position: 'absolute',
        left: Math.min(a.x, b.x) - 1,
        top: Math.min(a.y, b.y) - 1,
        width: Math.max(2, Math.abs(b.x - a.x)),
        height: Math.max(2, Math.abs(b.y - a.y)),
        background: 'var(--op-selection)',
      }}
    />
  );
}

function PencilPreview({ points, zoom }: { points: Array<{ x: number; y: number }>; zoom: number }) {
  const d = points.map((p, i) => {
    const s = worldToScreen(p);
    return `${i ? 'L' : 'M'}${s.x} ${s.y}`;
  });
  return (
    <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' }}>
      <path d={d.join(' ')} fill="none" stroke="#111" strokeWidth={3 * zoom} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
