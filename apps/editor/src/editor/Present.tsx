import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { displayName } from '@openpaper/core';
import { getState, replayAnimations, useEditor } from '../state/store.ts';
import { fitPresented, presentStep, scrollPresented, stopPresenting } from './present-actions.ts';
import { useView } from './view-prefs.ts';

/** Over the canvas while presenting: arrows, clicks and the wheel go through the artboards, Escape leaves. */
export function Present() {
  const present = useView((v) => v.present);
  return present ? <Stage index={present.index} ids={present.ids} /> : null;
}

const NEXT = new Set(['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'n']);
const PREVIOUS = new Set(['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'p']);

function Stage({ index, ids }: { index: number; ids: string[] }) {
  const doc = useEditor((s) => s.doc);
  const node = doc?.nodes[ids[index]!];
  const [awake, setAwake] = useState(true);
  const entered = useRef(false);

  // Leaves by itself when the artboard is deleted (an agent may be at work).
  useEffect(() => {
    if (!node) stopPresenting();
  }, [node]);

  // Each artboard comes on with its animations from the start.
  useLayoutEffect(() => {
    fitPresented();
    if (!getState().animationsPaused) replayAnimations();
  }, [index]);

  useEffect(() => {
    const fit = () => fitPresented();
    const viewport = document.querySelector('.op-canvas');
    const watch = new ResizeObserver(fit);
    if (viewport) watch.observe(viewport);
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') stopPresenting();
      else if (NEXT.has(e.key)) presentStep(1);
      else if (PREVIOUS.has(e.key)) presentStep(-1);
      else if (e.key === 'Home') presentStep(-Infinity);
      else if (e.key === 'End') presentStep(Infinity);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // Escape leaves full screen before any key event gets here: leave with it.
    const onFullscreen = () => {
      if (document.fullscreenElement) entered.current = true;
      else if (entered.current) stopPresenting();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => {
      watch.disconnect();
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('fullscreenchange', onFullscreen);
    };
  }, []);

  // The controls fade while the pointer rests.
  useEffect(() => {
    if (!awake) return;
    const timer = setTimeout(() => setAwake(false), 2500);
    return () => clearTimeout(timer);
  }, [awake, index]);

  return (
    <div
      className={`op-present${awake ? '' : ' idle'}`}
      data-op-overlay-ui
      onPointerMove={() => setAwake(true)}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        presentStep(e.clientX - r.left < r.width / 3 ? -1 : 1);
      }}
      onWheel={(e) => scrollPresented(e.deltaY)}
    >
      <div className="op-present-bar" onClick={(e) => e.stopPropagation()}>
        <button className="op-icon-btn small" title="Previous (←)" disabled={index === 0} onClick={() => presentStep(-1)}>
          <ChevronLeft size={15} />
        </button>
        <span className="op-truncate">
          {node ? displayName(node) : ''} <span className="op-label">{`${index + 1} / ${ids.length}`}</span>
        </span>
        <button className="op-icon-btn small" title="Next (→)" disabled={index === ids.length - 1} onClick={() => presentStep(1)}>
          <ChevronRight size={15} />
        </button>
        <button className="op-icon-btn small" title="Stop presenting (Esc)" onClick={stopPresenting}>
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
