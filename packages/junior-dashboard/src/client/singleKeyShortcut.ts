import { useLocalStorage } from "@uidotdev/usehooks";
import { useEffect } from "react";

const SINGLE_KEY_STORAGE_KEY = "junior:keyboard:single-key-shortcuts";

const OVERLAYS =
  "[data-dashboard-modal], [role='dialog'], [role='menu'], [role='listbox']";

export function useSingleKeyShortcutsSetting() {
  return useLocalStorage<boolean>(SINGLE_KEY_STORAGE_KEY, true);
}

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
