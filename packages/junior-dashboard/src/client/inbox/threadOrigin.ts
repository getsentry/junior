import { useEffect } from "react";
import { NavigationType, useNavigationType, type Location } from "react-router";
import * as z from "zod";

import {
  isThreadOrigin,
  type ThreadOrigin,
  type PaneRow,
} from "../components/layout/paneRows";
import { isSpacePath } from "../spaces/spaceRoutes";

export type ThreadOpener = ThreadOrigin | (string & {});

function isThreadOpener(value: string | undefined): value is ThreadOpener {
  return isThreadOrigin(value) || (!!value && isSpacePath(value));
}

const STORAGE_KEY = "junior:pane:conversation-origins";
const MAX_ORIGINS = 100;

export function paneRowLinkState(row: PaneRow) {
  return { paneRow: row };
}

function readPaneRow(state: unknown): string | undefined {
  return typeof state === "object" &&
    state !== null &&
    "paneRow" in state &&
    typeof state.paneRow === "string"
    ? state.paneRow
    : undefined;
}

export function useThreadOrigin(
  location: Location,
  lastList: ThreadOpener | undefined,
): ThreadOpener | undefined {
  const navigationType = useNavigationType();
  const conversation = location.pathname.startsWith("/conversations/");
  const saved = conversation ? readOrigins()[location.key] : undefined;
  const paneRow = readPaneRow(location.state);
  const origin = !conversation
    ? undefined
    : isThreadOpener(saved)
      ? saved
      : isThreadOrigin(paneRow)
        ? paneRow
        : navigationType !== NavigationType.Pop
          ? lastList
          : undefined;
  useEffect(() => {
    if (origin && origin !== saved) saveOrigin(location.key, origin);
  }, [location.key, origin, saved]);
  return origin;
}

const originsSchema = z.record(z.string(), z.string());

function readOrigins(): Record<string, string> {
  try {
    const parsed = originsSchema.safeParse(
      JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "{}"),
    );
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

function saveOrigin(key: string, origin: ThreadOpener) {
  const kept = Object.entries(readOrigins())
    .filter(([entry]) => entry !== key)
    .slice(1 - MAX_ORIGINS);
  try {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(Object.fromEntries([...kept, [key, origin]])),
    );
  } catch {}
}
