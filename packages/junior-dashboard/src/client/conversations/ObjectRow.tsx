import type { OwnedObjectAnnotation } from "@sentry/junior/api/schema";
import {
  objectFactFields,
  objectPresentation,
} from "@sentry/junior-plugin-api";
import { CircleAlert } from "lucide-react";
import { use } from "react";

import { ActorAvatar } from "../components/ActorAvatar";
import { ChangeSize } from "../components/ChangeSize";
import { ObjectIcon } from "../components/ObjectIcon";
import { StatusChip } from "../components/StatusChip";
import { MessageLink } from "../components/MessageLink";
import {
  isArtifactPreviewCard,
  OpenArtifactPreviewContext,
} from "./ArtifactPreviewPanel";
import { ObjectCard, webPageMeta } from "./ObjectCard";
import { ObjectImage } from "./ObjectImage";
import { useObjectPreviews } from "./objectPreviews";

/**
 * Show an object inside a reply as a compact row, like a Thread card: icon,
 * title over its reference, state, and up to two thumbnails. The whole row
 * opens the source, or the side panel of a dev preview. A reply with several
 * objects stays short; the link preview of an object chip still shows the
 * full card.
 */
export function ObjectRow(props: { card: OwnedObjectAnnotation }) {
  const { card } = props;
  const previews = useObjectPreviews(card);
  const openPreview = use(OpenArtifactPreviewContext);
  // An automation has its own card with its prompt and schedule, and a
  // chart, a trace, or a dashboard is only worth showing as its picture.
  if (
    (card.plugin === "junior" && card.objectType === "automation") ||
    card.facts?.type === "chart" ||
    card.facts?.type === "trace" ||
    card.facts?.type === "dashboard"
  ) {
    return <ObjectCard card={card} />;
  }
  const presentation = objectPresentation(card);
  const type = card.displayType ?? presentation.label;
  // A web page names its site and author, as its full card does. Another
  // label that repeats the title says nothing, so a fact names the object.
  const reference =
    card.objectType === "web_page"
      ? (webPageMeta(card) ?? type)
      : card.label === card.title
        ? (objectFactFields(card.facts)[0]?.value ?? type)
        : card.label;
  const images = [
    ...((card.facts?.type === "document" || card.facts?.type === "web_page") &&
    card.facts.thumbnailUrl
      ? [{ alt: "", src: card.facts.thumbnailUrl, srcSet: undefined }]
      : []),
    ...previews.map((image, index) => ({
      ...image,
      alt: `Description image ${index + 1}`,
    })),
  ].slice(0, 2);
  return (
    <section
      aria-label={`${type}: ${card.title}`}
      className="relative my-1 flex w-full min-w-0 max-w-[37.5rem] items-center gap-2.5 rounded-lg border border-dashboard-border-subtle bg-dashboard-surface-panel px-3 py-2 font-sans text-sm transition-colors hover:border-dashboard-border-emphasis hover:bg-dashboard-surface-hover"
    >
      {card.facts?.type === "person" && card.facts.avatarUrl ? (
        <ActorAvatar
          imageUrl={card.facts.avatarUrl}
          name={card.title}
          size="list"
        />
      ) : (
        <ObjectIcon {...card} size={16} />
      )}
      {/* The title, then its reference on a second, smaller line. */}
      <div className="flex min-w-0 flex-1 flex-col">
        {openPreview && isArtifactPreviewCard(card) ? (
          // The button covers the row, so the row opens the preview.
          <button
            className="min-w-0 cursor-pointer truncate text-left font-medium text-dashboard-text after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:outline-dashboard-focus"
            onClick={() => openPreview(card)}
            title={card.title}
            type="button"
          >
            {card.title}
          </button>
        ) : card.url ? (
          // No outbound icon: the row itself reads as a link to the source.
          <MessageLink
            // The link covers the row, so the whole row opens the source.
            className="min-w-0 truncate font-medium text-dashboard-text no-underline after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:outline-dashboard-focus"
            href={card.url}
            title={card.title}
          >
            {card.title}
          </MessageLink>
        ) : (
          <span
            className="min-w-0 truncate font-medium text-dashboard-text"
            title={card.title}
          >
            {card.title}
          </span>
        )}
        <span className="flex min-w-0 items-baseline gap-1.5 text-xs text-dashboard-text-faint">
          <span className="min-w-0 truncate">{reference}</span>
          {/* Above the row's link, so a pointer gets the exact counts. */}
          <ChangeSize
            className="relative"
            size={card.facts?.type === "code_change" ? card.facts : undefined}
          />
        </span>
      </div>
      {card.warning ? (
        // Positioned above the row's link so a pointer gets the tooltip.
        <span
          aria-label={card.warning}
          className="relative shrink-0"
          role="img"
          title={card.warning}
        >
          <CircleAlert aria-hidden className="size-3.5 text-amber-500" />
        </span>
      ) : null}
      {card.status ? (
        <StatusChip
          className="shrink-0"
          size="compact"
          tone={presentation.tone}
        >
          {card.status}
        </StatusChip>
      ) : null}
      {images.map((image) => (
        <ObjectImage
          key={image.src}
          alt={image.alt}
          className="h-8 w-14 shrink-0 rounded"
          src={image.src}
          srcSet={image.srcSet}
        />
      ))}
    </section>
  );
}
