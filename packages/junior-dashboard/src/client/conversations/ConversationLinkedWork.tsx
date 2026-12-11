import { objectPresentation, type ObjectType } from "@sentry/junior-plugin-api";
import { useEffect, type ReactElement } from "react";
import type { ConversationDetailReport } from "@sentry/junior/api/schema";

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
import { githubRepositoryFromUrl } from "./ConversationContextTags";
import { objectSource } from "./objectSource";
import { isArtifactAnnotation } from "./ConversationArtifacts";
import { DetailsGroups, DetailsRow, DetailsSection } from "./DetailsList";

type ConversationAnnotation = NonNullable<
  ConversationDetailReport["annotations"]
>[number];

/** One annotation that links to work outside Junior. */
export type ConversationLink = {
  description?: string;
  facts?: { type: string };
  key: string;
  label: string;
  /**
   * The server read no card, so the row has only the label and the link.
   * The row asks for the live card, so a viewer who can open the object
   * sees its title.
   */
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

/** Name a link status for a reader, such as "Merged" for `merged`. */
export function linkStatusLabel(status: string | undefined): string {
  if (!status) return "";
  return (
    resourceLinkStatusLabels[status] ??
    status.charAt(0).toUpperCase() + status.slice(1)
  );
}

/**
 * Pick the annotations that link to outside work, newest first as saved. A
 * resource link without an object type takes the type of its sidebar
 * annotation.
 */
export function conversationLinks(
  detail: ConversationDetailReport | undefined,
): ConversationLink[] {
  return (detail?.annotations ?? []).flatMap(
    (annotation: ConversationAnnotation): ConversationLink[] => {
      // Details lists artifacts on their own, where a dev preview opens.
      if (!annotation.url || isArtifactAnnotation(annotation)) return [];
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

/**
 * Show the outside work that a Conversation links to, one row each. Only
 * work that can need the reader leads; the rest, such as Tickets and merged
 * code changes, hides behind "Show more". A ref in the conversation's own
 * repository drops the repository, so `#91` stands for
 * `getsentry/payments#91`.
 */
export function ConversationLinkedWork(props: {
  /** List every link, grouped by kind. */
  all?: boolean;
  /** Open the full list. Overview links to it with a count. */
  onShowAll?: () => void;
  links: ConversationLink[];
  /** The one GitHub repository that the Conversation works in. */
  repository?: string | undefined;
}) {
  const row = (link: ConversationLink) =>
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

// Providers name states differently, so the full list groups by kind.
const leadingKinds = ["Code change", "Ticket", "Conversation"];

function linkGroups(
  links: readonly ConversationLink[],
  row: (link: ConversationLink) => ReactElement,
) {
  const byKind = new Map<string, ConversationLink[]>(
    leadingKinds.map((kind) => [kind, []]),
  );
  for (const link of links) {
    const kind = objectPresentation(link).label;
    byKind.set(kind, [...(byKind.get(kind) ?? []), link]);
  }
  return [...byKind].map(([kind, kindLinks]) => ({
    label: kind === "Person" ? "People" : `${kind}s`,
    // Work that can need the reader leads each group.
    rows: [
      ...kindLinks.filter(linkPending),
      ...kindLinks.filter((link) => !linkPending(link)),
    ].map(row),
  }));
}

/**
 * An open code change, a Conversation that needs input, or work that failed
 * or needs attention.
 */
function linkPending(link: ConversationLink): boolean {
  if (link.objectType === "code_change") {
    return link.status !== "merged" && link.status !== "closed";
  }
  // Conversation cards say "needs input" for a failed Turn or an open ask.
  if (link.objectType === "conversation") return link.status === "needs input";
  const { tone } = objectPresentation(link);
  return tone === "danger" || tone === "warning";
}

// Ask for the card at once: the row has no other way to start the request.
function LiveLinkRow(props: { link: ConversationLink }) {
  const { card, request } = useResolvedObject(props.link.url);
  useEffect(() => request(), [request]);
  return (
    <LinkRow link={card ? { ...props.link, label: card.title } : props.link} />
  );
}

/** Drop the repository from a ref in the conversation's own repository. */
function shortRef(link: ConversationLink, repository: string | undefined) {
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

function LinkRow(props: {
  link: ConversationLink;
  repository?: string | undefined;
}) {
  const { link } = props;
  const status = linkStatusLabel(link.status);
  // The shape shows the state, so only a failure that has no shape for it,
  // a failed deployment or a failing monitor, keeps its color. The icon
  // also covers a deployment saved as an Item.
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
  // An object link names its ref in the label and its title in the
  // description. A Conversation's label is its title and its description a
  // summary, so it shows the label alone, as other links do.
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
