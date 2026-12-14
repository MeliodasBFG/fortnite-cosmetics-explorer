import { useCallback, useEffect, useState, type RefObject } from 'react';

export const VIEWER_EXIT_HOTKEY_STORAGE_KEY = 'fn_viewer_exit_hotkey_v1';
export const DEFAULT_VIEWER_EXIT_HOTKEY = 'Escape';
const HOTKEY_CHANGED_EVENT = 'fn-viewer-hotkey-changed';

export function getViewerExitHotkey(): string {
  try {
    const saved = window.localStorage.getItem(VIEWER_EXIT_HOTKEY_STORAGE_KEY);
    if (saved && saved.trim().length > 0) {
      return saved.trim();
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_VIEWER_EXIT_HOTKEY;
}

export function setViewerExitHotkey(code: string): string {
  const normalized = (code || DEFAULT_VIEWER_EXIT_HOTKEY).trim() || DEFAULT_VIEWER_EXIT_HOTKEY;
  try {
    window.localStorage.setItem(VIEWER_EXIT_HOTKEY_STORAGE_KEY, normalized);
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(HOTKEY_CHANGED_EVENT, { detail: normalized }));
  return normalized;
}

export function formatViewerHotkeyLabel(code: string): string {
  if (!code || code === 'Escape') return 'Esc';
  if (code === 'Space') return 'Espacio';
  if (code === 'Backspace') return 'Retroceso';
  if (code === 'Enter') return 'Enter';
  if (code === 'Tab') return 'Tab';
  if (code === 'Delete') return 'Supr';
  if (code.startsWith('Key') && code.length === 4) return code.slice(3);
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  if (code.startsWith('Arrow')) return code.slice(5);
  return code;
}

function matchesConfiguredHotkey(e: KeyboardEvent, configured: string): boolean {
  if (!configured) return e.code === 'Escape' || e.key === 'Escape';
  if (e.code === configured) return true;
  if (configured === 'Escape' && e.key === 'Escape') return true;
  if (e.key.toLowerCase() === configured.toLowerCase()) return true;
  return false;
}

function isEditableFocus(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

/**
 * Provides unified 3D viewport presentation controls inside Tauri WebView2:
 * - 1-click Fullscreen mode (native Fullscreen API + instant full-viewport overlay fallback)
 * - Clean Hide HUD mode (hides all UI overlays including its own toggle button)
 * - Pedestal / Platform visibility toggle
 * - Configurable exit hotkey (defaults to Escape, customizable in Settings) that restores
 *   the full HUD AND exits fullscreen back to minimized in one keypress.
 */
export function useViewerFullscreen(targetRef: RefObject<HTMLElement | null>) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hudHidden, setHudHidden] = useState(false);
  const [showPlatform, setShowPlatform] = useState(true);
  const [exitHotkey, setExitHotkeyState] = useState<string>(() => getViewerExitHotkey());

  useEffect(() => {
    const onHotkeyChange = (evt: Event) => {
      const detail = (evt as CustomEvent<string>).detail;
      setExitHotkeyState(detail || getViewerExitHotkey());
    };
    const onStorage = (evt: StorageEvent) => {
      if (evt.key === VIEWER_EXIT_HOTKEY_STORAGE_KEY) {
        setExitHotkeyState(getViewerExitHotkey());
      }
    };
    window.addEventListener(HOTKEY_CHANGED_EVENT, onHotkeyChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(HOTKEY_CHANGED_EVENT, onHotkeyChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const exitFullscreen = useCallback(() => {
    setIsFullscreen(false);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  const enterFullscreen = useCallback(() => {
    setIsFullscreen(true);
    const el = targetRef.current;
    if (el && typeof el.requestFullscreen === 'function' && !document.fullscreenElement) {
      el.requestFullscreen().catch(() => {
        // Fixed full-viewport overlay remains active even if OS fullscreen is disallowed
      });
    }
  }, [targetRef]);

  const toggleFullscreen = useCallback(() => {
    if (isFullscreen) exitFullscreen();
    else enterFullscreen();
  }, [isFullscreen, enterFullscreen, exitFullscreen]);

  const hideHud = useCallback(() => {
    setHudHidden(true);
  }, []);

  const showHud = useCallback(() => {
    setHudHidden(false);
  }, []);

  const togglePlatform = useCallback(() => {
    setShowPlatform((prev) => !prev);
  }, []);

  const restoreAll = useCallback(() => {
    setHudHidden(false);
    setIsFullscreen(false);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      // If the browser exits OS fullscreen (e.g. native Escape), restore BOTH fullscreen & HUD
      if (!document.fullscreenElement && (isFullscreen || hudHidden)) {
        setIsFullscreen(false);
        setHudHidden(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isFullscreen && !hudHidden) return;
      // Don't hijack letter keys while typing in an input (Escape still works everywhere)
      if (exitHotkey !== 'Escape' && isEditableFocus(e.target)) return;
      if (matchesConfiguredHotkey(e, exitHotkey)) {
        e.preventDefault();
        restoreAll();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullscreen, hudHidden, exitHotkey, restoreAll]);

  return {
    isFullscreen,
    hudHidden,
    showPlatform,
    exitHotkey,
    exitHotkeyLabel: formatViewerHotkeyLabel(exitHotkey),
    toggleFullscreen,
    exitFullscreen,
    hideHud,
    showHud,
    togglePlatform,
    restoreAll,
  };
}
