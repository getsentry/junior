import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router";

import {
  useSingleKeyShortcut,
  useSingleKeyShortcutText,
} from "../singleKeyShortcut";
import { COMPOSER_PATH, FOCUS_REPLY_STATE } from "./threadRoutes";

const NEW_THREAD_KEY = "n";

/**
 * Open the composer on N, the first letter of New conversation. Every modifier
 * chord for "new" is taken by a browser, the OS, or AltGr on some layouts,
 * and no browser or OS binds a bare letter on a page.
 */
export function useNewThreadShortcut() {
  const navigate = useNavigate();
  // The router's path, which leaves out the dashboard's base path.
  const onComposer = useLocation().pathname === COMPOSER_PATH;
  const open = useCallback(() => {
    void navigate(COMPOSER_PATH, {
      replace: onComposer,
      state: FOCUS_REPLY_STATE,
    });
  }, [navigate, onComposer]);
  useSingleKeyShortcut(NEW_THREAD_KEY, open);
}

/** Shortcut text for New conversation, while single-key shortcuts are on. */
export function useNewThreadShortcutText(): string | undefined {
  return useSingleKeyShortcutText(NEW_THREAD_KEY);
}
