import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { NodeRecord } from '@openpaper/core';
import { picksLayers, useEditor } from '../../state/store.ts';
import { sizeTo } from '../actions.ts';
import { isPlaced } from './drop.ts';
import { chainOf, layoutBox, unionRects, viewportRect, type Rect } from './geometry.ts';
import { getGestureView, getToolView, gestureKind, startRadius, startResize, startRotate, subscribeGesture, subscribeToolView, type ResizeHandle } from './interactions.ts';
import { parseRadii, rotationOf, type Radii } from './transform.ts';

const CORNERS: ResizeHandle[] = ['nw', 'ne', 'se', 'sw'];
const SIDES: ResizeHandle[] = ['n', 'e', 's', 'w'];
/** Direction each handle pulls in, in degrees from "up". */
const HEADING: Record<ResizeHandle, number> = { n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270, nw: 315 };
const RESIZE_CURSORS = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize'];

/** The arrow that fits a handle, also when the layer is turned. */
const resizeCursor = (h: ResizeHandle, angle: number) => RESIZE_CURSORS[(((Math.round((HEADING[h] + angle) / 45) % 4) + 4) % 4)]!;

function rotateCursor(degrees: number): string {
  const arc = 'M5 15a10 10 0 0 1 10-10M12 2l3.5 3L12 8.5M2 12l3 3.5L8.5 12';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke-linecap="round" stroke-linejoin="round"><g transform="rotate(${Math.round(degrees)} 10 10)"><path d="${arc}" stroke="#fff" stroke-width="4"/><path d="${arc}" stroke="#000" stroke-width="1.6"/></g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 10 10, grab`;
}

/** Screen box of a selected layer: turned with it, unless a frame around it is turned too. */
interface Outline extends Rect {
  angle: number;
}

function outlineOf(node: NodeRecord, rect: Rect, zoom: number, live: Record<string, string> | undefined, chain: NodeRecord[]): Outline {
  const angle = rotationOf({ rotate: live?.rotate ?? node.styles.rotate, transform: live?.transform ?? node.styles.transform });
  const box = angle && chain.slice(1).every((n) => !rotationOf(n.styles)) ? layoutBox(node.id) : null;
  if (!box) return { ...rect, angle: 0 };
  const k = zoom * (Number(live?.scale) || 1);
  const width = box.width * k;
  const height = box.height * k;
  return { x: rect.x + rect.width / 2 - width / 2, y: rect.y + rect.height / 2 - height / 2, width, height, angle };
}

const boxStyle = (o: Outline): CSSProperties => ({
  position: 'absolute',
  left: o.x,
  top: o.y,
  width: o.width,
  height: o.height,
  ...(o.angle ? { transform: `rotate(${o.angle}deg)` } : {}),
});

/** Outlines of the selected layers, and the handles that resize, turn and round them. */
export function SelectionBox({ rects }: { rects: Record<string, Rect | null> }) {
  const selection = useEditor((s) => s.selection);
  const doc = useEditor((s) => s.doc);
  const tool = useEditor((s) => s.tool);
  const editing = useEditor((s) => !!s.editingTextId);
  const readOnly = useEditor((s) => !!s.preview);
  const transient = useEditor((s) => s.transient);
  const zoom = useEditor((s) => (s.pageId && s.cameras[s.pageId]?.zoom) || 1);
  const label = useSyncExternalStore(subscribeGesture, () => getGestureView().label);
  const clone = useSyncExternalStore(subscribeToolView, () => getToolView().clone);
  if (!doc) return null;

  // Layers on their way into another frame are drawn away from where they still are.
  const by = clone?.move ? { x: clone.dx * zoom, y: clone.dy * zoom } : { x: 0, y: 0 };
  const picked = selection.flatMap((id) => {
    const node = doc.nodes[id];
    const rect = rects[id];
    if (!node || !rect || node.component === 'PageRoot') return [];
    const at = { ...rect, x: rect.x + by.x, y: rect.y + by.y };
    return [{ node, rect: at, outline: outlineOf(node, at, zoom, transient[id], chainOf(doc, id)) }];
  });
  const all = unionRects(picked.map((p) => p.rect));
  if (!all) return null;
  const single = picked.length === 1 ? picked[0]! : null;
  const frame: Outline = single ? single.outline : { ...all, angle: 0 };
  const changeable = picked.filter((p) => !p.node.isLocked && (single || isPlaced(p.node)));
  const handles = picksLayers(tool) && !editing && !readOnly && changeable.length > (single ? 0 : 1);
  const ids = changeable.map((p) => p.node.id);
  const isArtboard = !!single && single.node.component === 'Frame' && doc.nodes[single.node.parentId ?? '']?.component === 'PageRoot';
  const box = single && !transient[single.node.id]?.scale ? layoutBox(single.node.id) : null;
  const size = box ?? { width: all.width / zoom, height: all.height / zoom };

  return (
    <>
      {picked.map(({ node, outline }) => (
        <div key={node.id} data-op-selected style={{ ...boxStyle(outline), outline: '1.5px solid var(--op-selection)' }} />
      ))}
      {handles && (
        <div data-op-handles style={{ ...boxStyle(frame), ...(single ? {} : { outline: '1px solid var(--op-selection)' }) }}>
          <Handles frame={frame} ids={ids} canRotate={tool === 'select' && !isArtboard} />
          {single && tool === 'select' && !isArtboard && <RadiusHandles node={single.node} frame={frame} live={transient[single.node.id]} zoom={zoom} />}
        </div>
      )}
      <div className="op-size-badge" style={{ left: all.x + all.width / 2, top: all.y + all.height + 8 }}>
        {label ?? `${Math.round(size.width)} × ${Math.round(size.height)}`}
      </div>
    </>
  );
}

/** Two presses this close together are a double-click. */
const DOUBLE_MS = 400;

function Handles({ frame, ids, canRotate }: { frame: Outline; ids: string[]; canRotate: boolean }) {
  const last = useRef({ handle: '', at: 0, x: 0, y: 0 });
  const press = (h: ResizeHandle) => (e: ReactPointerEvent) => {
    e.stopPropagation();
    const before = last.current;
    last.current = { handle: h, at: e.timeStamp, x: e.clientX, y: e.clientY };
    // Double-click: as big as the content, or with Alt as big as the parent. Told from the presses, since a
    // resize captures the pointer and the browser's own double-click then goes to the canvas.
    if (before.handle === h && e.timeStamp - before.at < DOUBLE_MS && Math.hypot(e.clientX - before.x, e.clientY - before.y) < 4) {
      last.current.handle = '';
      sizeTo(e.altKey ? 'fill' : 'hug', h.length === 2 ? 'both' : h === 'n' || h === 's' ? 'height' : 'width');
      return;
    }
    startResize(e.nativeEvent, ids, h);
  };
  const at = (h: ResizeHandle, size: number, out = 0): CSSProperties => ({
    position: 'absolute',
    width: size,
    height: size,
    left: `calc(${h.includes('w') ? 0 : h.includes('e') ? 100 : 50}% - ${size / 2 + (h.includes('w') ? out : h.includes('e') ? -out : 0)}px)`,
    top: `calc(${h.includes('n') ? 0 : h.includes('s') ? 100 : 50}% - ${size / 2 + (h.includes('n') ? out : h.includes('s') ? -out : 0)}px)`,
    pointerEvents: 'auto',
  });
  return (
    <>
      {canRotate &&
        CORNERS.map((h) => (
          <div
            key={`turn-${h}`}
            data-op-overlay-ui
            data-op-rotate={h}
            onPointerDown={(e) => {
              e.stopPropagation();
              startRotate(e.nativeEvent, ids);
            }}
            style={{ ...at(h, 18, 11), cursor: rotateCursor(HEADING[h] + 45 + frame.angle) }}
          />
        ))}
      {/* The edges themselves, on the outside so small layers can still be dragged by their middle. */}
      {SIDES.map((h) => {
        const across = h === 'n' || h === 's';
        return (
          <div
            key={`edge-${h}`}
            data-op-overlay-ui
            data-op-edge={h}
            onPointerDown={press(h)}
            onDoubleClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              pointerEvents: 'auto',
              cursor: resizeCursor(h, frame.angle),
              ...(across ? { left: 0, right: 0, height: 6 } : { top: 0, bottom: 0, width: 6 }),
              ...(h === 'n' ? { top: -5 } : h === 's' ? { bottom: -5 } : h === 'w' ? { left: -5 } : { right: -5 }),
            }}
          />
        );
      })}
      {[...CORNERS, ...SIDES].map((h) => {
        if ((h === 'n' || h === 's') && frame.width < 24) return null;
        if ((h === 'e' || h === 'w') && frame.height < 24) return null;
        return (
          <div
            key={h}
            data-op-overlay-ui
            data-op-handle={h}
            onPointerDown={press(h)}
            onDoubleClick={(e) => e.stopPropagation()}
            style={{ ...at(h, 8), background: '#fff', border: '1.5px solid var(--op-selection)', borderRadius: 2, cursor: resizeCursor(h, frame.angle) }}
          />
        );
      })}
    </>
  );
}

const ROUNDABLE = new Set(['Frame', 'Rectangle', 'Image', 'Video']);
/** Radius handles keep this far from the corner, so they never cover the resize handles. */
const INSET = 14;

/** Dots inside the corners of a layer, while the pointer is over it. */
function RadiusHandles({ node, frame, live, zoom }: { node: NodeRecord; frame: Outline; live: Record<string, string> | undefined; zoom: number }) {
  const [near, setNear] = useState(false);
  const at = useRef(frame);
  at.current = frame;
  const radii: Radii | null = parseRadii(live?.borderRadius ? live : node.styles);
  const usable = !!radii && (ROUNDABLE.has(node.component) || node.component.startsWith('Shader')) && Math.min(frame.width, frame.height) >= INSET * 4;
  useEffect(() => {
    if (!usable) return;
    const onMove = (e: PointerEvent) => {
      const vr = viewportRect();
      const f = at.current;
      const reach = f.angle ? Math.hypot(f.width, f.height) / 2 : 0;
      const x = e.clientX - vr.left - (f.x + f.width / 2);
      const y = e.clientY - vr.top - (f.y + f.height / 2);
      setNear(f.angle ? Math.hypot(x, y) < reach : Math.abs(x) < f.width / 2 && Math.abs(y) < f.height / 2);
    };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, [usable]);
  if (!usable || !radii || !(near || gestureKind() === 'radius')) return null;
  const most = Math.min(frame.width, frame.height) / 2;
  return (
    <>
      {radii.map((r, i) => {
        const inset = Math.min(most, Math.max(INSET, r * zoom)) - 4;
        return (
          <div
            key={i}
            data-op-overlay-ui
            data-op-radius={i}
            title="Corner radius (Alt: this corner)"
            onPointerDown={(e) => {
              e.stopPropagation();
              startRadius(e.nativeEvent, node.id, i);
            }}
            style={{
              position: 'absolute',
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: '#fff',
              border: '1.5px solid var(--op-selection)',
              pointerEvents: 'auto',
              cursor: 'default',
              ...(i === 0 || i === 3 ? { left: inset } : { right: inset }),
              ...(i < 2 ? { top: inset } : { bottom: inset }),
            }}
          />
        );
      })}
    </>
  );
}
