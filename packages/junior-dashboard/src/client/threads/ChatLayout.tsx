import type { FocusEvent, ReactNode, Ref } from "react";

import { cn } from "../styles";

export const transcriptScrollClassName =
  "thin-scrollbar px-4 pb-4 md:px-7 md:pb-6";

export function TranscriptColumn(props: {
  children: ReactNode;
  className?: string;
  full?: boolean;
}) {
  return (
    <section className="min-w-0">
      <div
        className={cn(
          props.full ? "w-full" : "mx-auto w-full max-w-[52.5rem] pt-5 md:pt-7",
          props.className,
        )}
      >
        {props.children}
      </div>
    </section>
  );
}

function markPointerFocus(event: FocusEvent<HTMLDivElement>) {
  const region = event.currentTarget;
  if (event.target !== region || region.matches(":focus-visible")) return;
  region.setAttribute("data-pointer-focus", "");
}

function clearPointerFocus(event: FocusEvent<HTMLDivElement>) {
  if (event.target !== event.currentTarget || !document.hasFocus()) return;
  event.currentTarget.removeAttribute("data-pointer-focus");
}

export function ChatLayout(props: {
  className?: string;
  dock?: ReactNode;
  header?: ReactNode;
  overlay?: ReactNode;
  scrollMinTall?: boolean;
  scroll: ReactNode;
  scrollAriaLabel?: string;
  scrollClassName?: string;
  scrollRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      className={cn(
        "grid h-full min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)_minmax(0,auto)]",
        props.scrollMinTall &&
          "grid-rows-[auto_minmax(7rem,1fr)_minmax(0,auto)]",
        props.className,
      )}
      data-file-drop-zone=""
    >
      <div className="min-w-0">{props.header}</div>
      <div className="@container/chat relative grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]">
        <div
          aria-label={props.scrollAriaLabel}
          className={cn(
            "min-h-0 overflow-y-auto overscroll-contain outline-none focus-visible:not-data-pointer-focus:ring-1 focus-visible:ring-inset focus-visible:ring-dashboard-focus",
            "[&:has(~[data-replaces-scrollbar])]:[scrollbar-width:none] [&:has(~[data-replaces-scrollbar])::-webkit-scrollbar]:hidden",
            props.scrollClassName,
          )}
          data-chat-scroll=""
          ref={props.scrollRef}
          tabIndex={props.scrollAriaLabel ? 0 : undefined}
          onBlur={clearPointerFocus}
          onFocus={markPointerFocus}
        >
          {props.scroll}
        </div>
        {props.overlay}
      </div>
      {props.dock}
    </div>
  );
}
