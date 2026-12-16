import { ExternalLink } from "lucide-react";
import type { CodeChangeSize } from "@sentry/junior-plugin-api";

import { ChangeSize } from "../components/ChangeSize";
import { objectToneClass } from "../components/ObjectIcon";
import { displayPlainText } from "../display-text/plainText";
import { buttonVariants } from "../components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../components/ui/tooltip";
import { cn } from "../styles";
import { fadeOverflowClass, fadeWhenOverflowing } from "../textFade";
import { GitHubMark } from "../threads/GitHubMark";
import { AskKindIcon } from "./askKind";
import type { CodeChangeHead } from "./codeChangeHead";
import { ROW_ACTION_BUTTON_CLASS } from "./RowHoverActions";

const STATE_PILL_CLASS =
  "relative -top-0.5 mr-1.5 inline-flex h-5 items-center gap-1 rounded-md border border-dashboard-accent/40 bg-dashboard-accent/10 px-1.5 align-middle font-sans text-xs font-medium leading-none whitespace-nowrap text-dashboard-accent";

export function CodeChangeTitle(props: {
  expanded: boolean;
  head: CodeChangeHead;
}) {
  const { title } = props.head;
  const category = [title.type, title.scope]
    .filter(Boolean)
    .join("/")
    .toLowerCase();
  return (
    <span
      className={cn(
        "min-w-0 break-words font-display text-base font-medium leading-snug text-dashboard-text",
        !props.expanded && "line-clamp-2",
      )}
      data-code-change-title=""
    >
      <span
        className={STATE_PILL_CLASS}
        data-code-change-state=""
        title={props.head.kind}
      >
        <AskKindIcon className="size-3 text-current" kind={props.head.kind} />
        {props.head.state}
      </span>
      {displayPlainText(title.text)}
      {category || title.breaking ? (
        <span
          className="ml-1.5 font-sans text-xs font-normal whitespace-nowrap text-dashboard-text-faint"
          data-code-change-type=""
        >
          {category}
          {category && title.breaking ? " " : null}
          {title.breaking ? (
            <span
              className={objectToneClass.danger}
              data-code-change-breaking=""
              title="Breaking change"
            >
              breaking
            </span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

export function CodeChangeSubtitle(props: {
  expanded: boolean;
  head: CodeChangeHead;
  size: CodeChangeSize | undefined;
  subtitle: string | undefined;
}) {
  return (
    <span className="flex min-w-0 items-baseline gap-x-1.5 text-xs text-dashboard-text-muted">
      <span className="shrink-0 tabular-nums">{props.head.reference}</span>
      <ChangeSize size={props.size} />
      {props.subtitle ? (
        <>
          <span aria-hidden="true" className="text-dashboard-text-faint">
            ·
          </span>
          <span
            className={
              props.expanded ? "min-w-0 break-words" : fadeOverflowClass
            }
            ref={fadeWhenOverflowing}
          >
            {props.subtitle}
          </span>
        </>
      ) : null}
    </span>
  );
}

export function CodeChangeOpenButton(props: {
  head: CodeChangeHead;
  secondary?: boolean;
}) {
  return (
    <a
      aria-label={props.head.openLabel}
      className={cn(
        buttonVariants({ variant: props.secondary ? "outline" : "default" }),
        "pointer-coarse:h-11 max-sm:px-2",
      )}
      data-code-change-open=""
      href={props.head.url}
      rel="noreferrer"
      target="_blank"
    >
      <OpenIcon head={props.head} />
      {props.head.openText}
    </a>
  );
}

export function CodeChangeOpenLink(props: { head: CodeChangeHead }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <a
            aria-label={props.head.openLabel}
            className={ROW_ACTION_BUTTON_CLASS}
            href={props.head.url}
            rel="noreferrer"
            target="_blank"
          >
            <OpenIcon head={props.head} />
          </a>
        }
      />
      <TooltipContent size="compact">{props.head.openLabel}</TooltipContent>
    </Tooltip>
  );
}

function OpenIcon(props: { head: CodeChangeHead }) {
  return props.head.onGitHub ? (
    <span aria-hidden="true" className="contents">
      <GitHubMark className="size-3.5" />
    </span>
  ) : (
    <ExternalLink aria-hidden="true" size={14} />
  );
}
