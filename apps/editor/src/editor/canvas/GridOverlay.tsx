import { useMemo } from 'react';
import type { NodeRecord } from '@openpaper/core';
import { useEditor } from '../../state/store.ts';
import { useView } from '../view-prefs.ts';
import { chainOf, type Rect } from './geometry.ts';
import { guideBands } from './layout-guides.ts';
import { useScreenRects } from './screen-rects.ts';

/** Pixel lines show from this zoom: closer together they would only grey the design out. */
const PIXEL_ZOOM = 8;
const NONE: NodeRecord[] = [];

/** Layout guides of frames, and the pixel grid. Drawn over the canvas, never part of the design. */
export function GridOverlay() {
  const doc = useEditor((s) => s.doc);
  const cam = useEditor((s) => (s.pageId ? s.cameras[s.pageId] : undefined));
  const showGuides = useView((v) => v.layoutGuides);
  const showPixels = useView((v) => v.pixelGrid);
  const focus = useView((v) => v.focus);
  // Other pages' frames aren't on the canvas and have no box, so they draw nothing.
  const frames = useMemo(() => {
    if (!doc || !showGuides) return NONE;
    const shown = (n: NodeRecord) => n.isVisible && (!focus || chainOf(doc, n.id).some((a) => focus.includes(a.id)));
    return Object.values(doc.nodes).filter((n) => n.layoutGuides?.length && shown(n));
  }, [doc, showGuides, focus]);
  const rects = useScreenRects(frames.map((n) => n.id));
  if (!cam) return null;
  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
      {frames.map((n) => rects[n.id] && <FrameGuides key={n.id} node={n} rect={rects[n.id]!} zoom={cam.zoom} />)}
      {showPixels && cam.zoom >= PIXEL_ZOOM && (
        <div
          data-op-pixel-grid
          style={{
            position: 'absolute',
            inset: 0,
            backgroundImage: 'linear-gradient(to right, rgba(128, 128, 128, 0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(128, 128, 128, 0.22) 1px, transparent 1px)',
            backgroundSize: `${cam.zoom}px ${cam.zoom}px`,
            backgroundPosition: `${cam.x % cam.zoom}px ${cam.y % cam.zoom}px`,
          }}
        />
      )}
    </div>
  );
}

function FrameGuides({ node, rect, zoom }: { node: NodeRecord; rect: Rect; zoom: number }) {
  const guides = node.layoutGuides!;
  const bands = guideBands(guides, { width: rect.width / zoom, height: rect.height / zoom });
  return (
    <div data-op-layout-guides style={{ position: 'absolute', left: rect.x, top: rect.y, width: rect.width, height: rect.height, overflow: 'hidden' }}>
      {bands.map((b, i) => (
        <div
          key={i}
          className="op-guide-band"
          style={b.axis === 'x' ? { left: b.start * zoom, width: b.size * zoom, top: 0, bottom: 0 } : { top: b.start * zoom, height: b.size * zoom, left: 0, right: 0 }}
        />
      ))}
      {guides.map((g, i) => {
        // Lines closer than 4 screen px would fill the frame.
        if (g.type !== 'grid' || g.size * zoom < 4) return null;
        const size = g.size * zoom;
        return <div key={`g${i}`} className="op-guide-grid" style={{ backgroundSize: `${size}px ${size}px` }} />;
      })}
    </div>
  );
}
