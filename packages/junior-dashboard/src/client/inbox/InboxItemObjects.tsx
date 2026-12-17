import { useQuery } from "@tanstack/react-query";
import type { OwnedObjectAnnotation } from "@sentry/junior/api/schema";
import type { ReactNode } from "react";

import { threadDetailQueryOptions } from "../threads/queries";
import { KnownObjectsProvider } from "../display-text/DisplayText";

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
