import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight } from 'lucide-react';

export interface MenuItem {
  id: string;
  label: string;
  /** Its keyboard shortcut, as shown. */
  keys?: string;
  /** A tick in front of it (undefined: no room kept for one unless another item has it). */
  checked?: boolean;
  disabled?: boolean;
  run?: () => void;
  /** Opens a menu of its own. */
  items?: MenuEntry[];
}
export type MenuEntry = MenuItem | 'separator';

const EDGE = 8;

/** Where the menu opens: at a point, or beside the item (or button) with this box. */
export type MenuAnchor = { x: number; y: number } | { beside: DOMRect } | { below: DOMRect };

/** Drop separators at the ends and next to each other, so sections can be left out freely. */
function tidyEntries(entries: MenuEntry[]): MenuEntry[] {
  return entries.filter((e, i) => e !== 'separator' || (entries.slice(0, i).some((x) => x !== 'separator') && entries.slice(i + 1).some((x) => x !== 'separator') && entries[i - 1] !== 'separator'));
}

/**
 * A menu drawn by the editor: arrow keys move through it, the right arrow opens a submenu, Escape closes it.
 * `children` go above the items (a zoom field, say).
 */
export function Menu({
  entries: all,
  anchor,
  onClose,
  label,
  children,
  footer,
  sub,
  focus = true,
}: {
  entries: MenuEntry[];
  anchor: MenuAnchor;
  onClose: () => void;
  label: string;
  children?: ReactNode;
  footer?: ReactNode;
  /** A submenu: its parent closes everything. */
  sub?: { back: () => void };
  focus?: boolean;
}) {
  const entries = tidyEntries(all);
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState<{ index: number; box: DOMRect; focus: boolean } | null>(null);
  const [pos, setPos] = useState<CSSProperties>({ opacity: 0 });
  const ticks = entries.some((e) => e !== 'separator' && e.checked !== undefined);

  useLayoutEffect(() => {
    const el = ref.current!;
    const { offsetWidth: w, offsetHeight: h } = el;
    const maxX = window.innerWidth - w - EDGE;
    const maxY = window.innerHeight - h - EDGE;
    let x: number;
    let y: number;
    if ('beside' in anchor) {
      const b = anchor.beside;
      x = b.right + w + EDGE > window.innerWidth ? b.left - w : b.right;
      y = b.top - 5;
    } else if ('below' in anchor) {
      x = anchor.below.right - w;
      y = anchor.below.bottom + 6;
    } else {
      x = anchor.x > maxX ? anchor.x - w : anchor.x;
      y = anchor.y;
    }
    setPos({ left: Math.max(EDGE, Math.min(x, maxX)), top: Math.max(EDGE, Math.min(y, maxY)), maxHeight: window.innerHeight - EDGE * 2 });
    if (focus && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (sub) return;
    const outside = (e: Event) => {
      if (!(e.target as Element | null)?.closest?.('[data-op-menu], .op-select-menu')) onClose();
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('wheel', outside, true);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('wheel', outside, true);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose, sub]);

  const boxOf = (i: number) => ref.current!.querySelector(`[data-index="${i}"]`)!.getBoundingClientRect();
  const choose = (i: number, byKey: boolean) => {
    const e = entries[i];
    if (!e || e === 'separator' || e.disabled) return;
    if (e.items) return setOpen({ index: i, box: boxOf(i), focus: byKey });
    onClose();
    e.run?.();
  };
  const move = (from: number, by: 1 | -1) => {
    for (let k = 1; k <= entries.length; k++) {
      const i = (((from + by * k) % entries.length) + entries.length) % entries.length;
      const e = entries[i];
      if (e && e !== 'separator' && !e.disabled) {
        setActive(i);
        setOpen(null);
        ref.current?.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: 'nearest' });
        return;
      }
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const typing = (e.target as HTMLElement).tagName === 'INPUT';
    if (typing && e.key !== 'Escape' && e.key !== 'ArrowDown') return e.stopPropagation();
    switch (e.key) {
      case 'ArrowDown':
        if (typing) ref.current?.focus();
        move(active, 1);
        break;
      case 'ArrowUp':
        move(active < 0 ? 0 : active, -1);
        break;
      case 'Home':
        move(-1, 1);
        break;
      case 'End':
        move(0, -1);
        break;
      case 'ArrowRight': {
        const entry = entries[active];
        if (entry && entry !== 'separator' && entry.items) choose(active, true);
        break;
      }
      case 'ArrowLeft':
        sub?.back();
        break;
      case 'Enter':
      case ' ':
        choose(active, true);
        break;
      case 'Escape':
        if (sub) sub.back();
        else onClose();
        break;
      case 'Tab':
        onClose();
        break;
      default:
        break;
    }
    // Nothing typed here reaches the canvas shortcuts.
    e.preventDefault();
    e.stopPropagation();
    e.nativeEvent.stopPropagation();
  };

  const child = open ? entries[open.index] : undefined;
  return createPortal(
    <>
      <div
        ref={ref}
        role="menu"
        aria-label={label}
        tabIndex={-1}
        data-op-menu
        data-op-overlay-ui
        className="op-popover op-menu op-scroll"
        style={pos}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => e.preventDefault()}
      >
        {children}
        {entries.map((e, i) =>
          e === 'separator' ? (
            <div key={`sep-${i}`} className="op-menu-sep" role="separator" />
          ) : (
            <div
              key={e.id}
              role={e.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={e.checked}
              aria-disabled={e.disabled || undefined}
              aria-haspopup={e.items ? 'menu' : undefined}
              aria-expanded={e.items ? open?.index === i : undefined}
              data-index={i}
              data-active={i === active || open?.index === i || undefined}
              className="op-menu-item"
              onPointerMove={() => {
                if (active !== i) setActive(i);
                if (e.items && !e.disabled) {
                  if (open?.index !== i) setOpen({ index: i, box: boxOf(i), focus: false });
                } else if (open) setOpen(null);
              }}
              onPointerLeave={() => setActive(-1)}
              onClick={() => choose(i, false)}
            >
              {ticks && <span className="op-menu-tick">{e.checked && <Check size={12} />}</span>}
              <span className="op-truncate">{e.label}</span>
              {e.keys && <span className="shortcut">{e.keys}</span>}
              {e.items && <ChevronRight size={12} className="op-menu-more" />}
            </div>
          )
        )}
        {footer}
      </div>
      {open && child && child !== 'separator' && child.items && (
        <Menu
          key={child.id}
          entries={child.items}
          anchor={{ beside: open.box }}
          label={child.label}
          onClose={onClose}
          focus={open.focus}
          sub={{
            back: () => {
              setOpen(null);
              ref.current?.focus();
            },
          }}
        />
      )}
    </>,
    document.body
  );
}
