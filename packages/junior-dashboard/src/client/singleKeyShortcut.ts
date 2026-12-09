import { useLocalStorage } from "@uidotdev/usehooks";
import { useEffect } from "react";

const SINGLE_KEY_STORAGE_KEY = "junior:keyboard:single-key-shortcuts";

// Layers that own the keyboard while they show. Details is not one: it sits
// beside the transcript and takes no letter keys.
const OVERLAYS =
  "[data-dashboard-modal], [role='dialog'], [role='menu'], [role='listbox']";

/**
 * Edit the browser-only choice to use shortcuts that are one letter with no
 * modifier. On by default. Speech input can type those letters by accident,
 * so WCAG 2.1.4 asks for a way to turn them off.
 */
export function useSingleKeyShortcutsSetting() {
  return useLocalStorage<boolean>(SINGLE_KEY_STORAGE_KEY, true);
}

/**
 * Run `run` when the reader presses `key` alone, while this browser keeps
 * single-key shortcuts on. The key waits while the reader types, or while a
 * menu or dialog is open. Keep `run` stable, such as with `useCallback`.
 */
export function useSingleKeyShortcut(key: string, run: () => void) {
  const [enabled] = useSingleKeyShortcutsSetting();
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
      if (event.key.toLowerCase() !== key) return;
      if (isTextEntry(event.target) || document.querySelector(OVERLAYS)) return;
      event.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, key, run]);
}

/**
 * Shortcut text for `key`, such as `C`, for a tooltip. Undefined while this
 * browser turns single-key shortcuts off, so no tooltip names a dead key.
 */
export function useSingleKeyShortcutText(key: string): string | undefined {
  const [enabled] = useSingleKeyShortcutsSetting();
  return enabled ? key.toUpperCase() : undefined;
}

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    Boolean(target.closest("input, textarea, select, [role='textbox']"))
  );
}
