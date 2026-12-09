import { useEffect } from "react";
import { useNavigate } from "react-router";

import { COMPOSER_PATH, FOCUS_REPLY_STATE } from "./conversationRoutes";

/** Shortcut text and `aria-keyshortcuts` value for New conversation. */
export const NEW_CONVERSATION_SHORTCUT = "C";

// Layers that own the keyboard while they show. Details is not one: it sits
// beside the transcript and takes no letter keys.
const OVERLAYS =
  "[data-dashboard-modal], [role='dialog'], [role='menu'], [role='listbox']";

/**
 * Open the composer on C, as Linear and Gmail create on C. Every modifier
 * chord for "new" is taken by a browser, the OS, or AltGr on some layouts,
 * and no browser or OS binds a bare letter on a page. The key waits while
 * the reader types, or while a menu or dialog is open.
 */
export function useNewConversationShortcut() {
  const navigate = useNavigate();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
      if (event.key.toLowerCase() !== "c") return;
      if (isTextEntry(event.target) || document.querySelector(OVERLAYS)) return;
      event.preventDefault();
      void navigate(COMPOSER_PATH, {
        replace: window.location.pathname === COMPOSER_PATH,
        state: FOCUS_REPLY_STATE,
      });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);
}

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    Boolean(target.closest("input, textarea, select, [role='textbox']"))
  );
}
