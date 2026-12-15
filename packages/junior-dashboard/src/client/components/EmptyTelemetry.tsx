import type { ReactNode } from "react";

import { Empty, EmptyDescription } from "./ui/empty";

export function EmptyTelemetry(props: { children: ReactNode }) {
  return (
    <Empty>
      <EmptyDescription>{props.children}</EmptyDescription>
    </Empty>
  );
}
