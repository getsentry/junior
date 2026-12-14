import { returnPathLabel, isCodePath } from "../components/layout/paneRows";
import { COMPOSER_PATH, isNewThreadPath } from "../threads/threadRoutes";
import { INBOX_VIEW_LABELS, parseInboxView } from "../inbox/inboxModel";
import { NAV_PAGES } from "../navPages";
import { CODE_ALL_PATH } from "../pages/code/codeRepositoryRoutes";
import { isSpacePath } from "../spaces/spaceRoutes";

export function inboxMobileHeader(
  pathname: string,
  search: string,
  returnPath: string,
): { backLabel?: string; backTo?: string; title?: string } {
  const back = (to: string) => ({
    backLabel: `Back to ${returnPathLabel(to)}`,
    backTo: to,
  });
  if (pathname === COMPOSER_PATH)
    return { ...back(returnPath), title: "New thread" };
  if (threadIdFromPath(pathname)) return back(returnPath);
  if (pathname === NAV_PAGES.code.to)
    return {
      backLabel: "Back to the Inbox entries",
      backTo: NAV_PAGES.inbox.to,
      title: "Code",
    };
  if (isCodePath(pathname)) return { ...back(CODE_ALL_PATH), title: "Code" };
  if (isSpacePath(pathname))
    return {
      backLabel: "Back to the Inbox entries",
      backTo: NAV_PAGES.inbox.to,
      title: "Space",
    };
  const view = new URLSearchParams(search).get("view");
  if (pathname === NAV_PAGES.inbox.to && view !== null)
    return {
      backLabel: "Back to the Inbox entries",
      backTo: NAV_PAGES.inbox.to,
      title: INBOX_VIEW_LABELS[parseInboxView(view)],
    };
  return {};
}

export function threadIdFromPath(pathname: string): string | undefined {
  if (isNewThreadPath(pathname)) return undefined;
  const match = pathname.match(/^\/conversations\/([^/]+)$/);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}
