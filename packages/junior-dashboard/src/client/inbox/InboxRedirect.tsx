import { Navigate, useSearchParams } from "react-router";

import { inboxViewPath } from "./inboxModel";
import { useInboxItemData } from "./queries";

export function isOldInboxLink(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.has("bundle") || (params.has("item") && !params.has("view"));
}

export function InboxRedirect() {
  const [params] = useSearchParams();
  const bundle = params.get("bundle");
  const itemId = params.get("item") ?? undefined;
  const item = useInboxItemData(bundle ? undefined : itemId);
  if (bundle === "automations") return <Navigate replace to="/automations" />;
  if (!bundle && itemId && item.isPending) return null;
  const view =
    bundle === "decisions" || bundle === "done"
      ? bundle
      : item.data && item.data.status !== "open"
        ? "done"
        : "inbox";
  return (
    <Navigate
      replace
      to={inboxViewPath(view, {
        itemId,
        snooze: Boolean(params.get("snooze")),
      })}
    />
  );
}
