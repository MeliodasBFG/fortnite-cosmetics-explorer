import { useCallback, useEffect, useState, type RefObject } from 'react';

export const VIEWER_EXIT_HOTKEY_STORAGE_KEY = 'fn_viewer_exit_hotkey_v1';
export const DEFAULT_VIEWER_EXIT_HOTKEY = 'Escape';
const HOTKEY_CHANGED_EVENT = 'fn-viewer-hotkey-changed';

export type ViewerHotkeyAction =
  | 'exitFullscreen'
  | 'gliderRedeploy'
  | 'recordToggle'
  | 'replayAction';

export const VIEWER_HOTKEY_STORAGE_KEYS: Record<ViewerHotkeyAction, string> = {
  exitFullscreen: VIEWER_EXIT_HOTKEY_STORAGE_KEY,
  gliderRedeploy: 'fn_viewer_glider_redeploy_hotkey_v1',
  recordToggle: 'fn_viewer_record_toggle_hotkey_v1',
  replayAction: 'fn_viewer_replay_action_hotkey_v1',
};

export const DEFAULT_VIEWER_HOTKEYS: Record<ViewerHotkeyAction, string> = {
  exitFullscreen: DEFAULT_VIEWER_EXIT_HOTKEY,
  gliderRedeploy: 'KeyR',
  recordToggle: 'F9',
  replayAction: 'KeyT',
};

export type ViewerHotkeysMap = Record<ViewerHotkeyAction, string>;

export function getViewerHotkey(action: ViewerHotkeyAction): string {
  try {
    const saved = window.localStorage.getItem(VIEWER_HOTKEY_STORAGE_KEYS[action]);
    if (saved && saved.trim().length > 0) {
      return saved.trim();
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_VIEWER_HOTKEYS[action];
}

export function getAllViewerHotkeys(): ViewerHotkeysMap {
  return {
    exitFullscreen: getViewerHotkey('exitFullscreen'),
    gliderRedeploy: getViewerHotkey('gliderRedeploy'),
    recordToggle: getViewerHotkey('recordToggle'),
    replayAction: getViewerHotkey('replayAction'),
  };
}

export function setViewerHotkey(action: ViewerHotkeyAction, code: string): string {
  const fallback = DEFAULT_VIEWER_HOTKEYS[action];
  const normalized = (code || fallback).trim() || fallback;
  try {
    window.localStorage.setItem(VIEWER_HOTKEY_STORAGE_KEYS[action], normalized);
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(
    new CustomEvent(HOTKEY_CHANGED_EVENT, { detail: { action, code: normalized } })
  );
  return normalized;
}

export function getViewerExitHotkey(): string {
  return getViewerHotkey('exitFullscreen');
}

export function setViewerExitHotkey(code: string): string {
  return setViewerHotkey('exitFullscreen', code);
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

export function matchesConfiguredHotkey(e: KeyboardEvent, configured: string): boolean {
  if (!configured) return e.code === 'Escape' || e.key === 'Escape';
  if (e.code === configured) return true;
  if (configured === 'Escape' && e.key === 'Escape') return true;
  if (e.key.toLowerCase() === configured.toLowerCase()) return true;
  if (
    configured.startsWith('Key') &&
    configured.length === 4 &&
    e.key.toLowerCase() === configured.slice(3).toLowerCase()
  ) {
    return true;
  }
  return false;
}

export function isEditableFocus(target: EventTarget | null): boolean {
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
 * Reactive hook returning all customizable 3D viewer hotkeys + their formatted display labels.
 */
export function useViewerHotkeys() {
  const [hotkeys, setHotkeys] = useState<ViewerHotkeysMap>(() => getAllViewerHotkeys());

  useEffect(() => {
    const refresh = () => setHotkeys(getAllViewerHotkeys());
    const onStorage = (evt: StorageEvent) => {
      if (!evt.key || Object.values(VIEWER_HOTKEY_STORAGE_KEYS).includes(evt.key)) {
        refresh();
      }
    };
    window.addEventListener(HOTKEY_CHANGED_EVENT, refresh);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(HOTKEY_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return {
    hotkeys,
    labels: {
      exitFullscreen: formatViewerHotkeyLabel(hotkeys.exitFullscreen),
      gliderRedeploy: formatViewerHotkeyLabel(hotkeys.gliderRedeploy),
      recordToggle: formatViewerHotkeyLabel(hotkeys.recordToggle),
      replayAction: formatViewerHotkeyLabel(hotkeys.replayAction),
    },
  };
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
    const onHotkeyChange = () => {
      setExitHotkeyState(getViewerExitHotkey());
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
