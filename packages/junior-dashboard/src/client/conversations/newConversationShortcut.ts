import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router";

import {
  useSingleKeyShortcut,
  useSingleKeyShortcutText,
} from "../singleKeyShortcut";
import { COMPOSER_PATH, FOCUS_REPLY_STATE } from "./conversationRoutes";

const NEW_CONVERSATION_KEY = "n";

/**
 * Open the composer on N, the first letter of New conversation. Every modifier
 * chord for "new" is taken by a browser, the OS, or AltGr on some layouts,
 * and no browser or OS binds a bare letter on a page.
 */
export function useNewConversationShortcut() {
  const navigate = useNavigate();
  // The router's path, which leaves out the dashboard's base path.
  const onComposer = useLocation().pathname === COMPOSER_PATH;
  const open = useCallback(() => {
    void navigate(COMPOSER_PATH, {
      replace: onComposer,
      state: FOCUS_REPLY_STATE,
    });
  }, [navigate, onComposer]);
  useSingleKeyShortcut(NEW_CONVERSATION_KEY, open);
}

/** Shortcut text for New conversation, while single-key shortcuts are on. */
export function useNewConversationShortcutText(): string | undefined {
  return useSingleKeyShortcutText(NEW_CONVERSATION_KEY);
}
