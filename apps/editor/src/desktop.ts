import { useEffect, useState } from 'react';

/**
 * The Windows desktop app around the editor. It sets `window.__openpaperDesktop` before the editor's scripts run
 * (so the first frame already has the title bar), again once the editor has loaded, and whenever something in it
 * changes, firing `openpaper-desktop` each time. In a browser there's no app, and none of this shows.
 */
export type DesktopUpdate = {
  version: string;
  /** The release notes on GitHub. */
  notes: string;
  /** What apps from before the title bar (0.7 and older) say: `starting` while Setup downloads and opens. */
  state: 'available' | 'starting' | 'failed';
  /** Newer apps: how far the update got. `ready`: downloaded, and restarting OpenPaper applies it. */
  phase?: 'available' | 'downloading' | 'ready' | 'installing' | 'failed';
  /** Bytes downloaded so far, and in all. */
  done?: number;
  total?: number;
  error?: string | null;
};

export type DesktopInfo = {
  version: string;
  /** The window has no Windows title bar, so the editor draws one (TitleBar). */
  titleBar?: boolean;
  maximized?: boolean;
  update: DesktopUpdate | null;
};

declare global {
  interface Window {
    __openpaperDesktop?: DesktopInfo;
    /** Tauri's bridge to the app. The app lets the editor call only the title bar's commands. */
    __TAURI_INTERNALS__?: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> };
  }
}

export function useDesktop(): DesktopInfo | undefined {
  const [info, setInfo] = useState(() => window.__openpaperDesktop);
  useEffect(() => {
    const onInfo = () => setInfo(window.__openpaperDesktop);
    window.addEventListener('openpaper-desktop', onInfo);
    onInfo();
    return () => window.removeEventListener('openpaper-desktop', onInfo);
  }, []);
  return info;
}

/** The title bar's requests: a window command such as `plugin:window|minimize`, or an update step. */
export function desktopCommand(command: string): void {
  window.__TAURI_INTERNALS__?.invoke(command).catch(() => {});
}
