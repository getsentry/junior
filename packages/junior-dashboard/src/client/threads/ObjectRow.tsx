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
  isPublishedArtifactCard,
  OpenArtifactPreviewContext,
} from "./ArtifactPreviewPanel";
import { FeedThreads } from "./feedThreads";
import { liveThreadCard } from "./liveThreadCard";
import { ObjectCard, webPageMeta } from "./ObjectCard";
import { ObjectImage } from "./ObjectImage";
import { useObjectPreviews } from "./objectPreviews";

export function ObjectRow(props: { card: OwnedObjectAnnotation }) {
  const card = liveThreadCard(props.card, use(FeedThreads));
  const previews = useObjectPreviews(card);
  const openPreview = use(OpenArtifactPreviewContext);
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
      <div className="flex min-w-0 flex-1 flex-col">
        {openPreview &&
        (isArtifactPreviewCard(card) || isPublishedArtifactCard(card)) ? (
          <button
            className="min-w-0 cursor-pointer truncate text-left font-medium text-dashboard-text after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:outline-dashboard-focus"
            onClick={() => openPreview(card)}
            title={card.title}
            type="button"
          >
            {card.title}
          </button>
        ) : card.url ? (
          <MessageLink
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
          <ChangeSize
            className="relative"
            size={card.facts?.type === "code_change" ? card.facts : undefined}
          />
        </span>
      </div>
      {card.warning ? (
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
