import { objectPresentation, type ObjectType } from "@sentry/junior-plugin-api";
import { useEffect, type ReactElement } from "react";
import type { ThreadDetailReport } from "@sentry/junior/api/schema";

import { ObjectIcon } from "../components/ObjectIcon";
import {
  MessageObjectsProvider,
  useResolvedObject,
} from "../display-text/DisplayText";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../components/ui/tooltip";
import { githubRepositoryFromUrl } from "./ThreadContextTags";
import { objectSource } from "./objectSource";
import { isArtifactAnnotation } from "./ThreadArtifacts";
import { isHtmlPageCard } from "./htmlPage";
import { DetailsGroups, DetailsRow, DetailsSection } from "./DetailsList";

type ThreadAnnotation = NonNullable<ThreadDetailReport["annotations"]>[number];

export type ThreadLink = {
  description?: string;
  facts?: { type: string };
  key: string;
  label: string;
  linkOnly?: boolean;
  objectType: ObjectType;
  plugin: string;
  status?: string;
  url: string;
};

const resourceLinkStatusLabels: Record<string, string> = {
  closed: "Closed",
  draft: "Draft",
  merged: "Merged",
  open: "Open",
  warning: "Needs attention",
};

export function linkStatusLabel(status: string | undefined): string {
  if (!status) return "";
  return (
    resourceLinkStatusLabels[status] ??
    status.charAt(0).toUpperCase() + status.slice(1)
  );
}

export function threadLinks(
  detail: ThreadDetailReport | undefined,
): ThreadLink[] {
  return (detail?.annotations ?? []).flatMap(
    (annotation: ThreadAnnotation): ThreadLink[] => {
      if (
        !annotation.url ||
        isArtifactAnnotation(annotation) ||
        isHtmlPageCard(annotation)
      ) {
        return [];
      }
      const sidebar = detail?.sidebarAnnotations?.find(
        (candidate) => candidate.key === annotation.key,
      );
      const objectType = annotation.objectType ?? sidebar?.objectType ?? "item";
      if (annotation.kind === "resource_link") {
        return [
          {
            key: `${annotation.plugin}:${annotation.key}`,
            label: annotation.label,
            linkOnly: true,
            objectType,
            plugin: annotation.plugin,
            url: annotation.url,
          },
        ];
      }
      const description =
        annotation.title !== annotation.label
          ? annotation.title
          : annotation.description;
      return [
        {
          ...(description ? { description } : undefined),
          ...(annotation.facts ? { facts: annotation.facts } : undefined),
          key: `${annotation.plugin}:${annotation.key}`,
          label: annotation.label,
          objectType,
          plugin: annotation.plugin,
          ...(annotation.status ? { status: annotation.status } : undefined),
          url: annotation.url,
        },
      ];
    },
  );
}

export function ThreadLinkedWork(props: {
  all?: boolean;
  onShowAll?: () => void;
  links: ThreadLink[];
  repository?: string | undefined;
}) {
  const row = (link: ThreadLink) =>
    link.linkOnly ? (
      <LiveLinkRow key={link.key} link={link} />
    ) : (
      <LinkRow key={link.key} link={link} repository={props.repository} />
    );
  if (props.all) {
    return (
      <MessageObjectsProvider>
        <DetailsGroups groups={linkGroups(props.links, row)} />
      </MessageObjectsProvider>
    );
  }
  return (
    <MessageObjectsProvider>
      <DetailsSection
        hidden={props.links.filter((link) => !linkPending(link)).length}
        onShowAll={props.onShowAll}
        rows={props.links.filter(linkPending).map(row)}
        title="Linked work"
      />
    </MessageObjectsProvider>
  );
}

const leadingKinds = ["Code change", "Ticket", "Thread"];

function linkGroups(
  links: readonly ThreadLink[],
  row: (link: ThreadLink) => ReactElement,
) {
  const byKind = new Map<string, ThreadLink[]>(
    leadingKinds.map((kind) => [kind, []]),
  );
  for (const link of links) {
    const kind = objectPresentation(link).label;
    byKind.set(kind, [...(byKind.get(kind) ?? []), link]);
  }
  return [...byKind].map(([kind, kindLinks]) => ({
    label: kind === "Person" ? "People" : `${kind}s`,
    rows: [
      ...kindLinks.filter(linkPending),
      ...kindLinks.filter((link) => !linkPending(link)),
    ].map(row),
  }));
}

function linkPending(link: ThreadLink): boolean {
  if (link.objectType === "code_change") {
    return link.status !== "merged" && link.status !== "closed";
  }
  if (link.objectType === "conversation") return link.status === "needs input";
  const { tone } = objectPresentation(link);
  return tone === "danger" || tone === "warning";
}

function LiveLinkRow(props: { link: ThreadLink }) {
  const { card, request } = useResolvedObject(props.link.url);
  useEffect(() => request(), [request]);
  return (
    <LinkRow link={card ? { ...props.link, label: card.title } : props.link} />
  );
}

function shortRef(link: ThreadLink, repository: string | undefined) {
  const linkRepository = githubRepositoryFromUrl(link.url)?.label;
  if (
    repository &&
    linkRepository?.toLowerCase() === repository.toLowerCase() &&
    link.label.toLowerCase().startsWith(linkRepository.toLowerCase())
  ) {
    return link.label.slice(linkRepository.length);
  }
  return link.label;
}

function LinkRow(props: { link: ThreadLink; repository?: string | undefined }) {
  const { link } = props;
  const status = linkStatusLabel(link.status);
  const presentation = objectPresentation(link);
  const tone =
    presentation.tone === "danger" &&
    (presentation.icon === "rocket" || presentation.icon === "bell")
      ? undefined
      : "neutral";
  const icon = (
    <ObjectIcon
      decorative
      facts={link.facts}
      objectType={link.objectType}
      size={16}
      status={link.status}
      tone={tone}
    />
  );
  const ref =
    link.description && link.objectType !== "conversation"
      ? shortRef(link, props.repository)
      : undefined;
  return (
    <DetailsRow
      href={link.url}
      icon={
        status ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span aria-label={status} className="inline-flex" role="img">
                  {icon}
                </span>
              }
            />
            <TooltipContent size="compact">{status}</TooltipContent>
          </Tooltip>
        ) : (
          icon
        )
      }
      title={
        ref ? (
          <>
            <span className="font-normal tabular-nums text-dashboard-text-muted">
              {ref}
            </span>{" "}
            {link.description}
          </>
        ) : (
          link.label
        )
      }
      tooltip={[link.label, objectSource(link.plugin), status, link.description]
        .filter(Boolean)
        .join(" · ")}
    />
  );
}
