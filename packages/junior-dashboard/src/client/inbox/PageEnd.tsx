import { useEffect, useEffectEvent, useRef } from "react";

import { InlineError } from "../components/InlineError";
import { Button } from "../components/ui/button";

export function RetryRow(props: {
  children: string;
  loading: boolean;
  onRetry(): void;
}) {
  return (
    <div className="flex items-center justify-center gap-2 py-3 text-xs">
      <InlineError className="w-auto">{props.children}</InlineError>
      <Button
        className="h-7 px-2 text-xs"
        disabled={props.loading}
        onClick={props.onRetry}
        variant="ghost"
      >
        Try again
      </Button>
    </div>
  );
}

export function PageEnd(props: {
  failed: boolean;
  loading: boolean;
  more: boolean;
  onRetry(): void;
  onShow(): void;
  progress: string;
}) {
  const sentinel = useRef<HTMLDivElement>(null);
  const onShow = useEffectEvent(props.onShow);
  const active = props.more && !props.failed;
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !active) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onShow();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, props.progress]);
  if (props.failed)
    return (
      <RetryRow loading={props.loading} onRetry={props.onRetry}>
        Could not load more.
      </RetryRow>
    );
  if (!props.more) return null;
  return (
    <div
      className="py-3 text-center font-sans text-xs text-dashboard-text-muted"
      ref={sentinel}
      role="status"
    >
      {props.loading ? "Loading more…" : null}
    </div>
  );
}
