import type { ReactNode } from "react";

import { formatDuration } from "../time";

export function Duration(props: {
  fallback?: ReactNode;
  value: number | undefined;
}) {
  return <>{formatDuration(props.value) || props.fallback || null}</>;
}
