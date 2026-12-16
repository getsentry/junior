import {
  createContext,
  useContext,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";

import { cn } from "../styles";
import { ThreadCatchUpButton, ThreadCatchUpCard } from "./ThreadCatchUp";

export const transcriptColumnsClass =
  "grid-cols-[1.5rem_minmax(0,1fr)] gap-2 md:grid-cols-[2rem_minmax(0,1fr)] md:gap-3";

export const transcriptAvatarClass = "mt-1 size-6 md:mt-0 md:size-8";

export function TranscriptRows({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      {...props}
      className={cn(
        "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1 comfortable:gap-3",
        className,
      )}
    />
  );
}

export function TranscriptUnreadMarker() {
  return (
    <div className="grid gap-2 py-1" data-transcript-unread-marker="">
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
        <span
          aria-label="New messages"
          className="h-px bg-dashboard-accent/50"
          role="separator"
        />
        <span
          aria-hidden="true"
          className="font-sans text-xs font-semibold text-dashboard-accent-text"
        >
          New
        </span>
        <div className="flex min-w-0 items-center gap-3">
          <span className="h-px flex-1 bg-dashboard-accent/50" />
          <ThreadCatchUpButton />
        </div>
      </div>
      <ThreadCatchUpCard />
    </div>
  );
}

export const TranscriptOpenRows = createContext<Map<string, boolean> | null>(
  null,
);

export function useTranscriptRowOpen(
  key: string | undefined,
  defaultOpen = false,
): [boolean, (open: boolean) => void] {
  const openRows = useContext(TranscriptOpenRows);
  const [open, setOpenState] = useState(() =>
    key === undefined ? undefined : openRows?.get(key),
  );
  const setOpen = (value: boolean) => {
    setOpenState(value);
    if (key !== undefined) openRows?.set(key, value);
  };
  return [open ?? defaultOpen, setOpen];
}

export function TranscriptRow(props: {
  anchorKey?: string;
  children: ReactNode;
  id?: string | undefined;
  indent?: boolean;
  seq?: number | undefined;
}) {
  return (
    <div
      className={cn(
        "rounded-lg py-1.5 transition-colors duration-500 motion-reduce:transition-none comfortable:py-2.5 data-highlighted:bg-dashboard-accent/[0.07]",
        props.indent && cn("grid", transcriptColumnsClass),
      )}
      data-scroll-anchor={props.anchorKey}
      data-transcript-seq={props.seq}
      id={props.id}
    >
      {props.indent ? (
        <div className="col-start-2 min-w-0">{props.children}</div>
      ) : (
        props.children
      )}
    </div>
  );
}
