import { useRef, useState, type ReactNode } from "react";
import { THREAD_TITLE_MAX_LENGTH } from "@sentry/junior/api/schema";

import { Input } from "../components/ui/input";
import { cn } from "../styles";

const titleTextRendering = "[text-rendering:inherit]";

export type ThreadTitleEdit = {
  editing: boolean;
  maxLength?: number | undefined;
  onEditingChange(editing: boolean): void;
  onSave(title: string): void;
};

export function EditableThreadTitle(
  props: ThreadTitleEdit & {
    children: ReactNode;
    className: string;
    title: string;
  },
) {
  if (!props.editing) return props.children;
  return (
    <TitleField
      className={props.className}
      maxLength={props.maxLength ?? THREAD_TITLE_MAX_LENGTH}
      onDone={(title) => {
        if (title !== undefined) props.onSave(title);
        props.onEditingChange(false);
      }}
      title={props.title}
    />
  );
}

function TitleField(props: {
  className: string;
  maxLength: number;
  onDone(title: string | undefined): void;
  title: string;
}) {
  const [draft, setDraft] = useState(props.title);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = draft.trim();
    const changed = save && next.length > 0 && next !== props.title;
    props.onDone(changed ? next : undefined);
  };
  return (
    <form
      className="-mx-1.5 min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        finish(true);
      }}
    >
      <Input
        aria-label="Thread title"
        autoFocus
        className={cn(
          "-my-px px-1.25 py-0",
          titleTextRendering,
          "max-md:text-base",
          props.className,
        )}
        enterKeyHint="done"
        maxLength={props.maxLength}
        onBlur={() => finish(true)}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }}
        value={draft}
      />
    </form>
  );
}
