import type { OwnedObjectAnnotation } from "@sentry/junior/api/schema";
import { objectPresentation } from "@sentry/junior-plugin-api";
import { useEffect, useState } from "react";
import { ObjectIcon, objectToneClass } from "../components/ObjectIcon";
import { FittingIcons } from "../threads/ThreadMeta";
import { linkStatusLabel } from "../threads/ThreadLinkedWork";
import {
  MessageObjectsProvider,
  useResolvedObject,
} from "../display-text/DisplayText";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../components/ui/tooltip";
import { cn } from "../styles";
import type { Thread } from "../types";
import { fadeOverflowClass, fadeWhenOverflowing } from "../textFade";

type Annotation = NonNullable<Thread["sidebarAnnotations"]>[number];
type CardAnnotation = Annotation & {
  objectType: NonNullable<Annotation["objectType"]>;
  title: string;
  url: string;
};

export const LINKED_WORK_LIMIT = 3;
export const OPEN_LINKED_WORK_LIMIT = 6;

const DONE_STATUSES = new Set([
  "archived",
  "canceled",
  "cancelled",
  "closed",
  "completed",
  "done",
  "merged",
  "resolved",
]);

export function isCard(annotation: Annotation): annotation is CardAnnotation {
  return Boolean(annotation.objectType && annotation.title && annotation.url);
}

export function linkedWorkObjects(
  annotations: readonly Annotation[],
): OwnedObjectAnnotation[] {
  return annotations.filter(isCard).map((annotation) => ({
    key: annotation.key,
    kind: "object",
    label: annotation.label,
    objectType: annotation.objectType,
    plugin: "",
    status: annotation.status,
    title: annotation.title,
    url: annotation.url,
  }));
}

export function rankLinkedWork<T extends Annotation>(
  annotations: readonly T[],
  subjects: ReadonlySet<string>,
): T[] {
  const rank = (annotation: T) =>
    annotation.url && subjects.has(annotation.url)
      ? 0
      : annotation.status && DONE_STATUSES.has(annotation.status)
        ? 2
        : 1;
  return [...annotations].sort((a, b) => rank(a) - rank(b));
}

function repoOf(key: string): string | undefined {
  return /^([\w.-]+\/[\w.-]+)#\d+$/.exec(key)?.[1];
}

export function mainRepo(
  annotations: readonly Annotation[],
): string | undefined {
  const counts = new Map<string, number>();
  let main: string | undefined;
  for (const annotation of annotations) {
    const repo = repoOf(annotation.key);
    if (!repo) continue;
    const count = (counts.get(repo) ?? 0) + 1;
    counts.set(repo, count);
    if (count > (main ? (counts.get(main) ?? 0) : 0)) main = repo;
  }
  return main;
}

function repeatsTitle(label: string, title: string | undefined): boolean {
  return Boolean(
    title &&
    (label.startsWith(title) || title.startsWith(label.replace(/…$/u, ""))),
  );
}

function workRef(
  work: { key: string; label: string; title?: string | undefined },
  main: string | undefined,
): { number?: string | undefined; repo?: string | undefined } {
  const repo = repoOf(work.key);
  if (!repo) {
    return repeatsTitle(work.label, work.title) ? {} : { number: work.label };
  }
  const number = work.key.slice(work.key.lastIndexOf("#"));
  return repo === main
    ? { number }
    : { number, repo: repo.slice(repo.indexOf("/") + 1) };
}

export type WorkLineObject = {
  key: string;
  label: string;
  objectType?: OwnedObjectAnnotation["objectType"] | undefined;
  status?: string | undefined;
  title?: string | undefined;
};

export function WorkLine(props: {
  href?: string | undefined;
  main: string | undefined;
  work: WorkLineObject;
}) {
  const { work } = props;
  const tone = work.objectType
    ? objectPresentation({ objectType: work.objectType, status: work.status })
        .tone
    : undefined;
  const ref = workRef(work, props.main);
  const name = work.title && work.title !== ref.number ? work.title : undefined;
  const className =
    "group/card flex min-w-0 items-center gap-1.5 rounded-sm font-sans text-xs no-underline focus-visible:outline-2 focus-visible:outline-dashboard-focus";
  const content = (
    <>
      <span className="flex shrink-0" data-status-tone={tone}>
        {work.objectType ? (
          <ObjectIcon
            objectType={work.objectType}
            size={14}
            status={work.status}
          />
        ) : null}
      </span>
      <span className="flex min-w-0 items-center">
        {name ? (
          <span
            className={cn(
              fadeOverflowClass,
              "text-dashboard-text group-hover/card:underline",
            )}
            ref={fadeWhenOverflowing}
          >
            {name}
          </span>
        ) : null}
        {ref.number ? (
          <span
            className={cn(
              "flex max-w-full shrink-0 items-baseline whitespace-nowrap tabular-nums text-dashboard-text-faint",
              name && "pl-1.5",
            )}
          >
            {ref.repo ? (
              <span
                className={cn(fadeOverflowClass, "max-w-24")}
                data-work-repo=""
                ref={fadeWhenOverflowing}
              >
                {ref.repo}
              </span>
            ) : null}
            <span
              className={cn(
                fadeOverflowClass,
                !name && "text-dashboard-text-muted",
              )}
              ref={fadeWhenOverflowing}
            >
              {ref.number}
            </span>
          </span>
        ) : null}
      </span>
    </>
  );
  const title = [
    work.title,
    ref.repo ? `${ref.repo}${ref.number}` : ref.number,
    linkStatusLabel(work.status),
  ]
    .filter(Boolean)
    .join(" · ");
  return props.href ? (
    <a
      className={className}
      data-linked-work-card=""
      href={props.href}
      rel="noreferrer"
      target="_blank"
      title={title}
    >
      {content}
    </a>
  ) : (
    <span className={className} data-linked-work-card="" title={title}>
      {content}
    </span>
  );
}

const WORK_GRID =
  "grid min-w-0 grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-x-4 gap-y-0.5";

export function InboxLinkedWork(props: {
  annotations: Annotation[];
  limit: number;
  main: string | undefined;
}) {
  const [all, setAll] = useState(false);
  const listed = all
    ? props.annotations
    : props.annotations.slice(0, props.limit);
  const shown = listed.filter((annotation) => annotation.title);
  const untitled = listed.filter((annotation) => !annotation.title);
  const more = props.annotations.length - props.limit;
  return (
    <div aria-label="Linked work" className="grid min-w-0 gap-1" role="group">
      {shown.length > 0 ? (
        <div
          className={cn(
            WORK_GRID,
            all && "max-h-60 overflow-y-auto overscroll-contain",
          )}
        >
          {shown.map((work) => (
            <WorkLine
              href={work.url}
              key={work.key}
              main={props.main}
              work={work}
            />
          ))}
        </div>
      ) : null}
      {untitled.length > 0 ? <WorkChipLine annotations={untitled} /> : null}
      {more > 0 ? (
        <button
          aria-expanded={all}
          className="justify-self-start rounded-sm text-xs text-dashboard-text-faint hover:text-dashboard-text-muted focus-visible:outline-2 focus-visible:outline-dashboard-focus"
          data-linked-work-more=""
          onClick={() => setAll(!all)}
          type="button"
        >
          {all ? "Show fewer" : `+${more} more`}
        </button>
      ) : null}
    </div>
  );
}

function shortRef(object: { key: string; label: string }): string {
  const hash = object.key.lastIndexOf("#");
  return hash >= 0 ? object.key.slice(hash) : object.label;
}

function WorkChip(props: { work: Annotation }) {
  const { work } = props;
  const tone = work.objectType
    ? objectPresentation({ objectType: work.objectType, status: work.status })
        .tone
    : undefined;
  const name = work.title ?? work.label;
  const ref = shortRef(work);
  const toneClass = tone ? objectToneClass[tone] : "text-dashboard-text-muted";
  const titled = !repeatsTitle(ref, name);
  const content = (
    <>
      {titled ? <span className="sr-only">{name} </span> : null}
      <span
        className={cn(fadeOverflowClass, "tabular-nums", toneClass)}
        data-status-tone={tone}
        ref={fadeWhenOverflowing}
      >
        {titled ? ref : name}
      </span>
    </>
  );
  const className =
    "inline-flex h-5 min-w-0 max-w-48 items-center rounded-sm font-sans text-xs no-underline";
  const chip = work.url ? (
    <a
      className={cn(
        className,
        "hover:underline focus-visible:outline-2 focus-visible:outline-dashboard-focus",
      )}
      data-linked-work-chip=""
      href={work.url}
      rel="noreferrer"
      target="_blank"
    >
      {content}
    </a>
  ) : (
    <span className={className} data-linked-work-chip="">
      {content}
    </span>
  );
  if (!titled) return chip;
  return (
    <Tooltip>
      <TooltipTrigger render={chip} />
      <TooltipContent size="compact">{name}</TooltipContent>
    </Tooltip>
  );
}

function WorkChipLine(props: { annotations: Annotation[] }) {
  return (
    <FittingIcons
      className="-m-0.5 h-6 min-w-0 gap-x-2.5 p-0.5"
      icons={props.annotations.map((work) => (
        <WorkChip key={work.key} work={work} />
      ))}
      overflow={(count) => (
        <span
          className="shrink-0 text-xs text-dashboard-text-faint"
          data-linked-work-overflow=""
        >
          +{count}
        </span>
      )}
    />
  );
}

export function InboxLinkedWorkChips(props: { annotations: Annotation[] }) {
  if (props.annotations.length === 0) return null;
  return (
    <span
      aria-label="Linked work"
      className="flex min-w-20 flex-1 basis-0 items-center gap-1"
      role="group"
    >
      <WorkChipLine annotations={props.annotations} />
    </span>
  );
}

function LinkCard(props: { main: string | undefined; url: string }) {
  const { card, request } = useResolvedObject(props.url);
  useEffect(request, [request]);
  if (!card) return null;
  return (
    <WorkLine
      href={card.url ?? props.url}
      main={props.main}
      work={{ ...card, title: card.title ?? card.label }}
    />
  );
}

export function InboxLinkCards(props: {
  links: string[];
  main: string | undefined;
}) {
  return (
    <MessageObjectsProvider>
      <div
        aria-label="Links"
        className={cn(WORK_GRID, "empty:hidden")}
        role="group"
      >
        {props.links.map((url) => (
          <LinkCard key={url} main={props.main} url={url} />
        ))}
      </div>
    </MessageObjectsProvider>
  );
}
