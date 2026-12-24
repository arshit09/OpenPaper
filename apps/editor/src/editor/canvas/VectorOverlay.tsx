import { useSyncExternalStore } from 'react';
import { applyMatrix, formatPath, transformPath, type Matrix, type Vec } from '@openpaper/core';
import { Circle, Spline, Trash2, Waypoints } from 'lucide-react';
import { worldToScreen } from './geometry.ts';
import { useMeasured } from './screen-rects.ts';
import { finishVector, getVectorView, subscribeVector, vectorClose, vectorDelete, vectorSmooth, vectorState, vectorToScreen, type VectorView } from './vector-edit.ts';
import { allPoints, keyOf, pointAt, shownHandles } from './vector-points.ts';

export const useVectorView = () => useSyncExternalStore(subscribeVector, getVectorView);

const f = (n: number) => Math.round(n * 100) / 100;
/** One path with a dot at every place: a drawing can have thousands, which is too many elements. */
const dots = (at: readonly Vec[], r: number) => at.map((p) => `M${f(p.x - r)} ${f(p.y)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`).join('');

const sameMatrix = (a: Matrix | null, b: Matrix | null) => (!a || !b ? a === b : a.every((n, i) => Math.abs(n - b[i]!) < (i < 4 ? 1e-6 : 0.01)));

/** The outline, points and curve handles of the vector layer being edited. */
export function VectorOverlay() {
  const view = useVectorView();
  return view && <Points view={view} />;
}

function Points({ view }: { view: VectorView }) {
  const m = useMeasured([view.id], () => vectorToScreen(view.id), sameMatrix);
  if (!m) return null;
  const { shapes, selected, hover, marquee } = view;
  const on = (p: Vec) => applyMatrix(m, p);
  const outline = shapes.map((s) => formatPath(s.paths.map((p) => transformPath(p, m)))).join('');
  const picked: Vec[] = [];
  const others: Vec[] = [];
  for (const r of allPoints(shapes)) (selected.has(keyOf(r)) ? picked : others).push(on(pointAt(shapes, r)!));
  const handles = shownHandles(shapes, selected).map((h) => ({ from: on(h.from), at: on(h.at) }));
  const over = hover?.kind === 'point' ? on(pointAt(shapes, hover)!) : hover?.kind === 'handle' ? on(pointAt(shapes, hover)![hover.side]!) : null;
  return (
    <svg data-op-vector={view.id} width="100%" height="100%" style={{ position: 'absolute', inset: 0, overflow: 'visible' }}>
      <path d={outline} fill="none" stroke="var(--op-selection)" strokeWidth={1} />
      {view.lines.map((l, i) => {
        const a = worldToScreen({ x: l.x1, y: l.y1 });
        const b = worldToScreen({ x: l.x2, y: l.y2 });
        return <path key={i} data-op-snap d={`M${a.x} ${a.y}L${b.x} ${b.y}`} stroke="#F24822" />;
      })}
      <path data-op-vector-stems d={handles.map((h) => `M${f(h.from.x)} ${f(h.from.y)}L${f(h.at.x)} ${f(h.at.y)}`).join('')} stroke="var(--op-selection)" strokeOpacity={0.6} fill="none" />
      <path data-op-vector-handles d={dots(handles.map((h) => h.at), 3)} fill="var(--op-selection)" stroke="#fff" />
      <path data-op-vector-points d={dots(others, 3.5)} fill="#fff" stroke="var(--op-selection)" strokeWidth={1.5} />
      <path data-op-vector-selected d={dots(picked, 4.5)} fill="var(--op-selection)" stroke="#fff" strokeWidth={1.5} />
      {over && <circle cx={over.x} cy={over.y} r={6.5} fill="none" stroke="var(--op-selection)" strokeWidth={1.5} />}
      {/* Where a press would add a point. */}
      {hover?.kind === 'segment' && <circle data-op-vector-add cx={on(hover.at).x} cy={on(hover.at).y} r={3.5} fill="var(--op-selection)" stroke="#fff" strokeWidth={1.5} />}
      {marquee && <rect x={marquee.x} y={marquee.y} width={marquee.width} height={marquee.height} fill="rgba(13,153,255,0.08)" stroke="var(--op-selection)" />}
    </svg>
  );
}

/** What can be done with the selected points, and the way out. */
export function VectorBar() {
  const view = useVectorView();
  if (!view) return null;
  const { points, smooth, corner, closed } = vectorState(view);
  return (
    <div className="op-vector-bar" data-op-overlay-ui role="toolbar" aria-label="Edit points">
      <span className="count">{points ? `${points} point${points === 1 ? '' : 's'}` : 'Select a point, or press a line to add one'}</span>
      {points > 0 && (
        <>
          <button className={`op-icon-btn${corner ? ' active' : ''}`} aria-pressed={corner} title="Corner (double-click a point to switch)" aria-label="Corner" onClick={() => vectorSmooth(false)}>
            <Waypoints size={15} />
          </button>
          <button className={`op-icon-btn${smooth ? ' active' : ''}`} aria-pressed={smooth} title="Curve (double-click a point to switch)" aria-label="Curve" onClick={() => vectorSmooth(true)}>
            <Spline size={15} />
          </button>
        </>
      )}
      {closed !== null && (
        <button className={`op-icon-btn${closed ? ' active' : ''}`} aria-pressed={closed} title={closed ? 'Open the path' : 'Close the path'} aria-label="Closed path" onClick={() => vectorClose(!closed)}>
          <Circle size={15} />
        </button>
      )}
      {points > 0 && (
        <button className="op-icon-btn" title="Delete points (Delete)" aria-label="Delete points" onClick={vectorDelete}>
          <Trash2 size={15} />
        </button>
      )}
      <button className="op-btn primary compact" title="Enter" onClick={finishVector}>
        Done
      </button>
    </div>
  );
}
