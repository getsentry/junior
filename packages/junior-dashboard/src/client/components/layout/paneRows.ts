import { parsePath } from "react-router";
import {
  INBOX_VIEW_LABELS,
  inboxViewOfPath,
  inboxViewPath,
  parseInboxView,
  type InboxView,
} from "../../inbox/inboxModel";
import { COMPOSER_PATH } from "../../threads/threadRoutes";
import type { DashboardHeaderNavItem } from "../../shell/components/layout/DashboardHeader";
import { NAV_PAGES } from "../../navPages";
import { isSpacePath } from "../../spaces/spaceRoutes";

export type PaneRow = InboxView | "automations" | "code" | (string & {});

export type ThreadOrigin = InboxView | "code";

export type PaneRowMark = "page" | "origin";

const INBOX_PATH = inboxViewPath("inbox");

const under = (pathname: string, root: string) =>
  pathname === root || pathname.startsWith(`${root}/`);

export const isInboxView = (row: PaneRow | undefined): row is InboxView =>
  row !== undefined && Object.hasOwn(INBOX_VIEW_LABELS, row);

export function isCodePath(path: string): boolean {
  return under(parsePath(path).pathname ?? "/", NAV_PAGES.code.to);
}

export function returnPathLabel(path: string): string {
  if (isCodePath(path)) return "Code";
  if (isSpacePath(parsePath(path).pathname ?? "/")) return "Space";
  return INBOX_VIEW_LABELS[inboxViewOfPath(path)];
}

export const isThreadOrigin = (row: PaneRow | undefined): row is ThreadOrigin =>
  row === "code" || isInboxView(row);

export function isOldAutomationsPath(location: {
  pathname: string;
  search: string;
}): boolean {
  const params = new URLSearchParams(location.search);
  return (
    (location.pathname === "/" && params.get("view") === "automations") ||
    (location.pathname === "/review" && params.get("bundle") === "automations")
  );
}

export function paneDestinationForPath(
  pathname: string,
): "automations" | "inbox" | undefined {
  if (pathname === INBOX_PATH || under(pathname, "/conversations"))
    return "inbox";
  if (under(pathname, "/automations")) return "automations";
  return undefined;
}

export function paneRowForPath(
  location: { pathname: string; search: string },
  navItems: readonly DashboardHeaderNavItem[],
  origin: ThreadOrigin | undefined,
): PaneRow | undefined {
  const { pathname } = location;
  if (isOldAutomationsPath(location)) return "automations";
  if (isCodePath(pathname)) return "code";
  if (pathname === INBOX_PATH)
    return parseInboxView(new URLSearchParams(location.search).get("view"));
  if (under(pathname, "/conversations")) return origin ?? "conversations";
  if (under(pathname, "/automations")) return "automations";
  return navItems.find(
    (item) => item.to.startsWith("/plugins/") && under(pathname, item.to),
  )?.key;
}

export function paneRowMark(pathname: string): PaneRowMark {
  return pathname !== COMPOSER_PATH && under(pathname, "/conversations")
    ? "origin"
    : "page";
}

export function paneRowRoot(
  row: PaneRow,
  navItems: readonly DashboardHeaderNavItem[],
): string {
  if (isInboxView(row)) return inboxViewPath(row);
  if (row === "automations") return "/automations";
  if (row === "code") return NAV_PAGES.code.to;
  return navItems.find((item) => item.key === row)?.to ?? "/";
}

export function paneRowLabel(
  row: PaneRow,
  navItems: readonly DashboardHeaderNavItem[],
): string {
  if (isInboxView(row)) return INBOX_VIEW_LABELS[row];
  if (row === "automations") return "Automations";
  if (row === "code") return "Code";
  return navItems.find((item) => item.key === row)?.label ?? "Inbox";
}
