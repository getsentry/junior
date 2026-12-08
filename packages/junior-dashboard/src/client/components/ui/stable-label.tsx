import type { ReactNode } from "react";

/**
 * Show one label in the width of the widest of `labels`, so a swap such as
 * "Save" to "Saving…" moves nothing beside it. The other labels are drawn
 * by CSS, so they add no text to the page.
 */
export function StableLabel(props: {
  children: ReactNode;
  labels: readonly string[];
}) {
  return (
    <span className="inline-grid justify-items-center *:col-start-1 *:row-start-1">
      <span>{props.children}</span>
      {props.labels.map((label) => (
        <span
          aria-hidden="true"
          className="invisible before:content-[attr(data-label)]"
          data-label={label}
          key={label}
        />
      ))}
    </span>
  );
}
