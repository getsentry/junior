import type { CodeChangeSize } from "@sentry/junior-plugin-api";

import { codeChangeSize } from "../codeChangeSize";
import type { ListedObject } from "../display-text/DisplayText";
import { listedChangeSize } from "../listedCodeChange";
import { CLOSED_TONE_CLASS, OPEN_TONE_CLASS } from "../threads/ThreadMeta";
import { cn } from "../styles";

export function ChangeSize(props: {
  className?: string;
  size: CodeChangeSize | undefined;
}) {
  const size = codeChangeSize(props.size);
  if (!size) return null;
  return (
    <span
      className={cn(
        "shrink-0 whitespace-nowrap font-sans font-normal tabular-nums",
        props.className ?? "text-xs text-dashboard-text-muted",
      )}
      data-code-change-size=""
      title={size.label}
    >
      <span aria-hidden>
        {size.added ? (
          <span className={OPEN_TONE_CLASS}>{size.added}</span>
        ) : null}
        {size.added && size.removed ? " " : null}
        {size.removed ? (
          <span className={CLOSED_TONE_CLASS}>{size.removed}</span>
        ) : null}
        {(size.added || size.removed) && size.files ? " · " : null}
        {size.files}
      </span>
      <span className="sr-only">{size.label}</span>
    </span>
  );
}

export function ListedChangeSize(props: {
  className?: string;
  listed: ListedObject;
}) {
  if (!props.listed.settled) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-block h-3 w-16 animate-pulse rounded-md bg-dashboard-fill-soft align-middle motion-reduce:animate-none",
          props.className,
        )}
        data-code-change-size-pending=""
      />
    );
  }
  return (
    <ChangeSize
      className={props.className}
      size={listedChangeSize(props.listed)}
    />
  );
}
