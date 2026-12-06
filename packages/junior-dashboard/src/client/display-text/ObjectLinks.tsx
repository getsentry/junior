import type {
  ConversationDetailReport,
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
import { ObjectCard } from "../conversations/ObjectCard";
import {
  ObjectPreviewsContext,
  objectPreviewsFromAnnotations,
} from "../conversations/objectPreviews";
import {
  knownObjectsFromAnnotations,
  objectUrlKey,
  type KnownObjects,
} from "./knownObjects";
import { useAnchorClass } from "./links";
import { MessageLink } from "../components/MessageLink";
import { PersonInline, PersonReference } from "../components/PersonReference";

// Fits most live cards, such as a pull request or a task. A taller card
// scrolls in its body.
const RESERVED_PREVIEW_HEIGHT_CLASS = "h-[min(22rem,var(--available-height))]";

const KnownObjectsContext = createContext<KnownObjects>(new Map());

/**
 * Let display text show the saved object of each link that points to an
 * Annotation of this Conversation, until the link's live card resolves.
 */
export function KnownObjectsProvider(props: {
  annotations: ConversationDetailReport["annotations"];
  /**
   * More saved objects, such as an Inbox row's linked work, for the links
   * that no Annotation names.
   */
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

/**
 * Return the saved object that a link points to, when one is known.
 */
export function useKnownObject(href: string | undefined): {
  card: OwnedObjectAnnotation | undefined;
} {
  const objects = useContext(KnownObjectsContext);
  const key = href ? objectUrlKey(href) : undefined;
  return { card: key ? objects.get(key) : undefined };
}

// A long title would fill a sentence. The card shows all of it.
const MAX_LINK_TITLE_CHARS = 80;

/**
 * Return the link text of an object: its title, then its short label, such
 * as "Fix the retry (#3035)". A repository prefix is dropped from the label.
 * A message has no title of its own, so its link shows where it is.
 */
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

// A link without a title of its own uses its label as the title, and a long
// title can be cut short as the label, with or without "…". Neither label
// adds anything.
function labelRepeatsTitle(card: OwnedObjectAnnotation): boolean {
  const label = card.label.endsWith("…") ? card.label.slice(0, -1) : card.label;
  return card.title.startsWith(label);
}

/**
 * Lead a link label in running text with the state icon of a pull request or
 * an open or closed issue. Other labels stay plain text. A card without a
 * state, such as a saved one, shows no icon: gray would read as a draft.
 */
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
  // A browser may break a line right after an icon. The nowrap parent of the
  // icon and the label's first letter stops that. The label still wraps.
  return (
    <span className="whitespace-nowrap">
      <ObjectIcon
        // One em keeps the icon to the size of the text around it.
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

/** Return the thumbnail of a video or image page, the only part it shows alone. */
export function mediaThumbnail(
  card: OwnedObjectAnnotation,
): string | undefined {
  return card.facts?.type === "web_page" && card.facts.media
    ? card.facts.thumbnailUrl
    : undefined;
}

/**
 * Show the object card when the reader hovers or focuses the link. With
 * `reserveHeight`, the card has a fixed height, so it does not jump when a
 * live card replaces a saved one.
 */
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
      // The hover card is the frame, so it stays whole while the card scrolls.
      content={
        <ObjectCard
          card={props.card}
          className="my-0 rounded-none border-0"
          fill={props.reserveHeight}
        />
      }
      // Running text links carry no outbound icon, so a paragraph of links
      // reads as text.
      trigger={<MessageLink className={props.className} href={props.href} />}
    >
      {props.children}
    </HoverPreview>
  );
}

/**
 * Show a bare URL in running text as a plain link with the object title. The
 * link opens the URL and previews the card.
 */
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

/**
 * Show the thumbnail of a video or image page that stands alone on its line.
 * The image opens the URL and previews the card. A thumbnail that fails to
 * load shows the title link instead.
 */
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

/**
 * Show a bare URL to a person in running text as a GitHub-style mention:
 * the photo, then `@Name`. A person with a People page gets the person card;
 * another account, such as a GitHub account, previews its own card.
 */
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
