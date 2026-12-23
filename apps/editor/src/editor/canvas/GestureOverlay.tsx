import { useSyncExternalStore } from 'react';
import { useEditor } from '../../state/store.ts';
import type { Distance, Segment } from './canvas-math.ts';
import { screenRectOf, worldToScreen, type Point } from './geometry.ts';
import { getGestureView, subscribeGesture } from './interactions.ts';
import { getPenView, subscribePen, type PenView } from './pen.ts';
import { LINE_COLOR, lineDrawing, penPath } from './shapes.ts';

const RED = '#F24822';
const crisp = (n: number) => Math.round(n) + 0.5;

function onScreen(l: Segment): Segment {
  const a = worldToScreen({ x: l.x1, y: l.y1 });
  const b = worldToScreen({ x: l.x2, y: l.y2 });
  return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

/** What a drag lines up with, the frame it would drop into, and the line or path being drawn. */
export function GestureOverlay() {
  const { snap, dropTarget, line } = useSyncExternalStore(subscribeGesture, getGestureView);
  const pen = useSyncExternalStore(subscribePen, getPenView);
  // Re-draws with the view: all of this is placed from the camera.
  const cam = useEditor((s) => (s.pageId ? s.cameras[s.pageId] : undefined));
  const target = dropTarget ? screenRectOf(dropTarget) : null;
  if (!cam || (!snap.lines.length && !snap.gaps.length && !target && !line && !pen)) return null;
  return (
    <>
      {target && (
        <div data-op-drop-target style={{ position: 'absolute', left: target.x, top: target.y, width: target.width, height: target.height, outline: '2px solid var(--op-selection)' }} />
      )}
      <svg data-op-gesture width="100%" height="100%" style={{ position: 'absolute', inset: 0, overflow: 'visible' }}>
        <g stroke={RED} shapeRendering="crispEdges">
          {snap.lines.map((l, i) => {
            const s = onScreen(l);
            return <line key={i} data-op-snap x1={crisp(s.x1)} y1={crisp(s.y1)} x2={crisp(s.x2)} y2={crisp(s.y2)} />;
          })}
          {snap.gaps.map((g, i) => (
            <Gap key={i} gap={g} />
          ))}
        </g>
        {line && (
          <g transform={`matrix(${cam.zoom} 0 0 ${cam.zoom} ${cam.x} ${cam.y})`}>
            <LinePreview from={line.from} to={line.to} arrow={line.arrow} />
          </g>
        )}
        {pen && <PenPreview pen={pen} cam={cam} />}
      </svg>
      {snap.gaps.map((g, i) => {
        const s = onScreen(g);
        return (
          <div key={i} className="op-gap-label" style={{ left: (s.x1 + s.x2) / 2, top: (s.y1 + s.y2) / 2, transform: g.axis === 'x' ? 'translate(-50%, 5px)' : 'translate(5px, -50%)' }}>
            {Math.round(g.value)}
          </div>
        );
      })}
    </>
  );
}

/** A gap with its two ends marked. */
function Gap({ gap }: { gap: Distance }) {
  const s = onScreen(gap);
  const tick = 4;
  return gap.axis === 'x' ? (
    <path d={`M${crisp(s.x1)} ${crisp(s.y1)}H${crisp(s.x2)}M${crisp(s.x1)} ${crisp(s.y1) - tick}v${tick * 2}M${crisp(s.x2) - 1} ${crisp(s.y1) - tick}v${tick * 2}`} />
  ) : (
    <path d={`M${crisp(s.x1)} ${crisp(s.y1)}V${crisp(s.y2)}M${crisp(s.x1) - tick} ${crisp(s.y1)}h${tick * 2}M${crisp(s.x1) - tick} ${crisp(s.y2) - 1}h${tick * 2}`} />
  );
}

/** The same drawing the tool will make. */
function LinePreview({ from, to, arrow }: { from: Point; to: Point; arrow: boolean }) {
  const { svg, box } = lineDrawing(from, to, { arrow });
  const d = /\bd="([^"]+)"/.exec(svg)?.[1];
  return <path transform={`translate(${box.x} ${box.y})`} d={d} fill="none" stroke={LINE_COLOR} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />;
}

function PenPreview({ pen, cam }: { pen: PenView; cam: { x: number; y: number; zoom: number } }) {
  const at = (p: Point) => ({ x: p.x * cam.zoom + cam.x, y: p.y * cam.zoom + cam.y });
  const last = pen.points.at(-1)!;
  const matrix = `matrix(${cam.zoom} 0 0 ${cam.zoom} ${cam.x} ${cam.y})`;
  const thin = 1 / cam.zoom;
  return (
    <>
      <g transform={matrix} fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={penPath(pen.points, false)} stroke={LINE_COLOR} strokeWidth={2} />
        {pen.next && <path d={penPath([last, pen.closing ? pen.points[0]! : pen.next], false)} stroke="var(--op-selection)" strokeWidth={thin * 1.5} />}
      </g>
      {last.handle && <Handle at={at(last)} out={at({ x: last.x + last.handle.x, y: last.y + last.handle.y })} into={at({ x: last.x - last.handle.x, y: last.y - last.handle.y })} />}
      {pen.points.map((p, i) => {
        const s = at(p);
        const first = i === 0 && pen.closing;
        return <circle key={i} data-op-pen-point cx={s.x} cy={s.y} r={first ? 5 : 3.5} fill={first ? 'var(--op-selection)' : '#fff'} stroke="var(--op-selection)" strokeWidth={1.5} />;
      })}
    </>
  );
}

function Handle({ at, out, into }: { at: Point; out: Point; into: Point }) {
  return (
    <g stroke="var(--op-selection)" fill="#fff">
      <path d={`M${into.x} ${into.y}L${at.x} ${at.y}L${out.x} ${out.y}`} fill="none" />
      <circle cx={out.x} cy={out.y} r={2.5} />
      <circle cx={into.x} cy={into.y} r={2.5} />
    </g>
  );
}
