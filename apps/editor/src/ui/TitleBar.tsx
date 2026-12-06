import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, CircleAlert, RotateCw } from 'lucide-react';
import { Logo } from './Logo.tsx';
import { useEscape } from './useEscape.ts';
import { desktopCommand, useDesktop, type DesktopUpdate } from '../desktop.ts';
import '../styles/titlebar.css';

/** Windows' own caption glyphs: Segoe Fluent Icons on Windows 11, Segoe MDL2 Assets on 10. */
const GLYPH = { minimize: '', maximize: '', restore: '', close: '' };

/**
 * The Windows app's title bar. The window has no Windows one, so the editor draws it: the page's title, the update
 * button when there's a newer version, and the window buttons. Dragging anywhere else on it moves the window, and a
 * double-click maximizes it (Tauri's `data-tauri-drag-region`). In a browser, nothing.
 */
export function TitleBar() {
  const info = useDesktop();
  const title = useDocumentTitle();
  const active = useWindowActive();
  if (!info?.titleBar) return null;
  const maximized = !!info.maximized;
  return (
    <header className={active ? 'op-titlebar' : 'op-titlebar inactive'} data-tauri-drag-region="deep">
      <Logo withText={false} size={14} />
      <span className="op-titlebar-title">{title}</span>
      <div className="op-titlebar-end">
        {info.update && <UpdateButton update={info.update} current={info.version} />}
        <div className="op-titlebar-controls">
          <WindowButton label="Minimize" glyph={GLYPH.minimize} command="plugin:window|minimize" />
          <WindowButton
            label={maximized ? 'Restore' : 'Maximize'}
            glyph={maximized ? GLYPH.restore : GLYPH.maximize}
            command="plugin:window|toggle_maximize"
          />
          {/* Closing hides OpenPaper to the tray, so agents keep working. */}
          <WindowButton label="Close" glyph={GLYPH.close} command="plugin:window|close" close />
        </div>
      </div>
    </header>
  );
}

function WindowButton({ label, glyph, command, close }: { label: string; glyph: string; command: string; close?: boolean }) {
  return (
    <button
      type="button"
      className={close ? 'op-titlebar-ctl close' : 'op-titlebar-ctl'}
      title={label}
      aria-label={label}
      // Like Windows' own: out of the tab order, and clicking one leaves the focus where it was.
      tabIndex={-1}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => desktopCommand(command)}
    >
      {glyph}
    </button>
  );
}

/**
 * Update in two steps: the button (or its panel) downloads the new version in the background while you keep
 * working, then "Restart to update" closes OpenPaper, puts the new version in and opens it again.
 */
function UpdateButton({ update, current }: { update: DesktopUpdate; current: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const phase = update.phase ?? 'available';
  const percent = update.total ? Math.min(100, Math.floor(((update.done ?? 0) / update.total) * 100)) : 0;
  useEscape(() => setOpen(false), open);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  const download = () => desktopCommand('download_update');
  const restart = () => desktopCommand('restart_to_update');

  let button;
  if (phase === 'ready' || phase === 'installing') {
    button = (
      <button type="button" className="op-titlebar-update primary" disabled={phase === 'installing'} onClick={restart} title={`Restart OpenPaper to update to ${update.version}`}>
        <RotateCw size={13} />
        {phase === 'installing' ? 'Restarting…' : 'Restart to update'}
      </button>
    );
  } else if (phase === 'downloading') {
    button = (
      <button type="button" className="op-titlebar-update quiet" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ProgressRing value={percent / 100} />
        Downloading {percent}%
      </button>
    );
  } else if (phase === 'failed') {
    button = (
      <button type="button" className="op-titlebar-update quiet failed" onClick={() => setOpen(!open)} aria-expanded={open}>
        <CircleAlert size={13} />
        Update failed
      </button>
    );
  } else {
    button = (
      <button type="button" className="op-titlebar-update primary" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ArrowDownToLine size={13} />
        Update available
      </button>
    );
  }

  return (
    <div className="op-titlebar-update-box" ref={box}>
      {button}
      {open && phase !== 'installing' && (
        // Not part of the drag region: its text can be selected, and clicking it doesn't move the window.
        <div className="op-titlebar-pop" role="dialog" aria-label="Update OpenPaper" data-tauri-drag-region="false">
          <div className="op-titlebar-pop-title">OpenPaper {update.version} is available</div>
          {phase === 'downloading' ? (
            <>
              <div className="op-titlebar-pop-bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${percent}%` }} />
              </div>
              <p className="op-titlebar-pop-text">
                Downloading · {mb(update.done ?? 0)} of {mb(update.total ?? 0)}. Keep working: you’ll restart OpenPaper once it’s done.
              </p>
            </>
          ) : phase === 'ready' ? (
            <p className="op-titlebar-pop-text">Downloaded. Restart OpenPaper to finish: it closes and opens again in a few seconds.</p>
          ) : phase === 'failed' ? (
            <p className="op-titlebar-pop-text op-titlebar-pop-error">{update.error ?? 'The update couldn’t finish.'}</p>
          ) : (
            <p className="op-titlebar-pop-text">
              You have {current}. It downloads in the background while you keep working, then restart OpenPaper to finish.
            </p>
          )}
          <div className="op-titlebar-pop-actions">
            <a className="op-btn outline" href={update.notes} target="_blank" rel="noreferrer">
              What’s new
            </a>
            {phase === 'ready' ? (
              <button type="button" className="op-btn primary" onClick={restart}>
                Restart to update
              </button>
            ) : phase !== 'downloading' ? (
              <button type="button" className="op-btn primary" onClick={download}>
                {phase === 'failed' ? 'Try again' : 'Download'}
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

function ProgressRing({ value }: { value: number }) {
  const r = 5;
  const length = 2 * Math.PI * r;
  return (
    <svg className="op-titlebar-ring" width="13" height="13" viewBox="0 0 13 13" aria-hidden="true">
      <circle cx="6.5" cy="6.5" r={r} />
      <circle cx="6.5" cy="6.5" r={r} strokeDasharray={length} strokeDashoffset={length * (1 - value)} />
    </svg>
  );
}

function mb(bytes: number): string {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

/** The page's title, which the window's taskbar button shows too: "Name — OpenPaper" with a file open. */
function useDocumentTitle(): string {
  const [title, setTitle] = useState(document.title);
  useEffect(() => {
    const observer = new MutationObserver(() => setTitle(document.title));
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);
  return title || 'OpenPaper';
}

/** Whether the window has the focus: the title bar fades when it doesn't, like Windows' own. */
function useWindowActive(): boolean {
  const [active, setActive] = useState(() => document.hasFocus());
  useEffect(() => {
    const onFocus = () => setActive(true);
    // Focus moving into one of the page's frames (a live site) blurs the window too, but it's still active.
    const onBlur = () => setTimeout(() => setActive(document.hasFocus()));
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);
  return active;
}
