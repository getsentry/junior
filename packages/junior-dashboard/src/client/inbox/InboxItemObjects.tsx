import { useQuery } from "@tanstack/react-query";
import type { OwnedObjectAnnotation } from "@sentry/junior/api/schema";
import type { ReactNode } from "react";

import { threadDetailQueryOptions } from "../threads/queries";
import { KnownObjectsProvider } from "../display-text/DisplayText";

/**
 * Let Inbox item text show the objects saved on the Thread that owns
 * the item. It reads that Thread's detail from the cache only, so a
 * Thread that the page did not load, or an item that no Thread
 * owns, shows plain links, or the `cards` that the caller already has.
 */
export function InboxItemObjects(props: {
  cards?: readonly OwnedObjectAnnotation[];
  children: ReactNode;
  threadId: string | undefined;
}) {
  const annotations = useQuery({
    ...threadDetailQueryOptions(props.threadId),
    enabled: false,
  }).data?.annotations;
  return (
    <KnownObjectsProvider annotations={annotations} cards={props.cards}>
      {props.children}
    </KnownObjectsProvider>
  );
}
