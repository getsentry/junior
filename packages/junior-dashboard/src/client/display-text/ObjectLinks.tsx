import type {
  ThreadDetailReport,
  OwnedObjectAnnotation,
} from "@sentry/junior/api/schema";
import { objectPresentation } from "@sentry/junior-plugin-api";
import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { HoverPreview } from "../components/ui/hover-preview";
import { ObjectIcon } from "../components/ObjectIcon";
import { ObjectCard } from "../threads/ObjectCard";
import {
  ObjectPreviewsContext,
  objectPreviewsFromAnnotations,
} from "../threads/objectPreviews";
import {
  knownObjectsFromAnnotations,
  objectUrlKey,
  type KnownObjects,
} from "./knownObjects";
import { useAnchorClass } from "./links";
import { MessageLink } from "../components/MessageLink";
import { PersonInline, PersonReference } from "../components/PersonReference";

const RESERVED_PREVIEW_HEIGHT_CLASS = "h-[min(22rem,var(--available-height))]";

const KnownObjectsContext = createContext<KnownObjects>(new Map());

export function KnownObjectsProvider(props: {
  annotations: ThreadDetailReport["annotations"];
  cards?: readonly OwnedObjectAnnotation[];
  children: ReactNode;
}) {
  const value = useMemo(() => {
    const objects = new Map(knownObjectsFromAnnotations(props.annotations));
    for (const card of props.cards ?? []) {
      const key = card.url ? objectUrlKey(card.url) : undefined;
      if (key && !objects.has(key)) objects.set(key, card);
    }
    return objects;
  }, [props.annotations, props.cards]);
  const previews = useMemo(
    () => objectPreviewsFromAnnotations(props.annotations),
    [props.annotations],
  );
  return (
    <KnownObjectsContext.Provider value={value}>
      <ObjectPreviewsContext.Provider value={previews}>
        {props.children}
      </ObjectPreviewsContext.Provider>
    </KnownObjectsContext.Provider>
  );
}

export function useKnownObject(href: string | undefined): {
  card: OwnedObjectAnnotation | undefined;
} {
  const objects = useContext(KnownObjectsContext);
  const key = href ? objectUrlKey(href) : undefined;
  return { card: key ? objects.get(key) : undefined };
}

const MAX_LINK_TITLE_CHARS = 80;

function objectLinkText(card: OwnedObjectAnnotation): string {
  if (card.objectType === "message") return card.label;
  const hash = card.label.lastIndexOf("#");
  const label =
    hash > 0 && card.label.slice(0, hash).includes("/")
      ? card.label.slice(hash)
      : card.label;
  const title =
    card.title.length > MAX_LINK_TITLE_CHARS
      ? `${card.title.slice(0, MAX_LINK_TITLE_CHARS - 1).trimEnd()}…`
      : card.title;
  return labelRepeatsTitle(card) ? title : `${title} (${label})`;
}

function labelRepeatsTitle(card: OwnedObjectAnnotation): boolean {
  const label = card.label.endsWith("…") ? card.label.slice(0, -1) : card.label;
  return card.title.startsWith(label);
}

export function ObjectStateLabel(props: {
  card: OwnedObjectAnnotation;
  children: ReactNode;
}) {
  const { card } = props;
  const showsState =
    card.status !== undefined &&
    (card.objectType === "code_change" ||
      (card.objectType === "task" &&
        objectPresentation(card).tone !== "neutral"));
  if (!showsState) return props.children;
  return (
    <span className="whitespace-nowrap">
      <ObjectIcon
        className="mr-[0.25em] size-[1em]"
        decorative
        facts={card.facts}
        objectType={card.objectType}
        status={card.status}
      />
      <span className="whitespace-normal">{props.children}</span>
    </span>
  );
}

export function mediaThumbnail(
  card: OwnedObjectAnnotation,
): string | undefined {
  return card.facts?.type === "web_page" && card.facts.media
    ? card.facts.thumbnailUrl
    : undefined;
}

export function ObjectLinkPreview(props: {
  card: OwnedObjectAnnotation;
  children: ReactNode;
  className: string;
  href: string;
  reserveHeight?: boolean | undefined;
}) {
  return (
    <HoverPreview
      className={
        props.reserveHeight ? RESERVED_PREVIEW_HEIGHT_CLASS : undefined
      }
      content={
        <ObjectCard
          card={props.card}
          className="my-0 rounded-none border-0"
          fill={props.reserveHeight}
        />
      }
      trigger={<MessageLink className={props.className} href={props.href} />}
    >
      {props.children}
    </HoverPreview>
  );
}

export function ObjectTitleLink(props: {
  card: OwnedObjectAnnotation;
  href: string;
  reserveHeight?: boolean;
}) {
  const className = useAnchorClass();
  return (
    <ObjectLinkPreview
      card={props.card}
      className={className}
      href={props.href}
      reserveHeight={props.reserveHeight}
    >
      <ObjectStateLabel card={props.card}>
        {objectLinkText(props.card)}
      </ObjectStateLabel>
    </ObjectLinkPreview>
  );
}

export function ObjectThumbnailLink(props: {
  card: OwnedObjectAnnotation;
  href: string;
  src: string;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return <ObjectTitleLink {...props} />;
  return (
    <ObjectLinkPreview
      card={props.card}
      className="block w-fit max-w-full rounded-md focus-visible:outline-2 focus-visible:outline-dashboard-focus"
      href={props.href}
    >
      <img
        alt={props.card.title}
        className="aspect-video w-80 max-w-full rounded-md border border-dashboard-border object-cover"
        loading="lazy"
        onError={() => setFailed(true)}
        src={props.src}
      />
    </ObjectLinkPreview>
  );
}

export function PersonLink(props: {
  card: OwnedObjectAnnotation;
  href: string;
  reserveHeight?: boolean;
}) {
  const { card } = props;
  const facts = card.facts?.type === "person" ? card.facts : undefined;
  const className = useAnchorClass("person");
  const person = {
    avatarUrl: facts?.avatarUrl,
    email: facts?.email,
    name: card.label,
  };
  if (person.email) {
    return (
      <PersonReference
        className={className}
        highlightSelf
        label={`@${card.label}`}
        person={person}
      />
    );
  }
  return (
    <PersonInline person={person}>
      <ObjectLinkPreview
        card={card}
        className={className}
        href={props.href}
        reserveHeight={props.reserveHeight}
      >
        @{card.label}
      </ObjectLinkPreview>
    </PersonInline>
  );
}
