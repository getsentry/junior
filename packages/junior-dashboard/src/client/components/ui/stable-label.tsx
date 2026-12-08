import type { ReactNode } from "react";

/**
 * Show one label in the width of the widest of `labels`, so a swap such as
 * "Save" to "Saving…" moves nothing beside it. The other labels are drawn
 * by CSS, so they add no text to the page. Next to an icon, `align="start"`
 * keeps the label beside it.
 */
export function StableLabel(props: {
  children: ReactNode;
  align?: "start";
  labels: readonly string[];
}) {
  return (
    <span
      className={`inline-grid *:col-start-1 *:row-start-1 ${props.align === "start" ? "justify-items-start" : "justify-items-center"}`}
    >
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
