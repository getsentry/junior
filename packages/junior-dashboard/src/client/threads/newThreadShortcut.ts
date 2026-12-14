import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router";

import {
  useSingleKeyShortcut,
  useSingleKeyShortcutText,
} from "../singleKeyShortcut";
import { COMPOSER_PATH, FOCUS_REPLY_STATE } from "./threadRoutes";

const NEW_THREAD_KEY = "n";

export function useNewThreadShortcut() {
  const navigate = useNavigate();
  const onComposer = useLocation().pathname === COMPOSER_PATH;
  const open = useCallback(() => {
    void navigate(COMPOSER_PATH, {
      replace: onComposer,
      state: FOCUS_REPLY_STATE,
    });
  }, [navigate, onComposer]);
  useSingleKeyShortcut(NEW_THREAD_KEY, open);
}

export function useNewThreadShortcutText(): string | undefined {
  return useSingleKeyShortcutText(NEW_THREAD_KEY);
}
