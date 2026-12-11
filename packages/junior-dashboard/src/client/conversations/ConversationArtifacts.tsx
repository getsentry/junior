import type { ConversationDetailReport } from "@sentry/junior/api/schema";
import { use } from "react";

import { ObjectIcon } from "../components/ObjectIcon";
import {
  type ArtifactPreviewCard,
  isArtifactPreviewCard,
  OpenArtifactPreviewContext,
} from "./ArtifactPreviewPanel";
import { DetailsRow, DetailsSection } from "./DetailsList";

type ConversationAnnotation = NonNullable<
  ConversationDetailReport["annotations"]
>[number];

/** One artifact of a Conversation, with its dev preview when it has one. */
type ConversationArtifact = {
  preview?: ArtifactPreviewCard;
  slug: string;
  title: string;
  url: string;
};

/** Report whether an annotation is an artifact card or a dev preview card. */
export function isArtifactAnnotation(
  annotation: ConversationAnnotation,
): boolean {
  return (
    annotation.kind === "object" &&
    annotation.plugin === "junior" &&
    (annotation.subject?.kind === "artifact" ||
      annotation.subject?.kind === "artifact_preview")
  );
}

/**
 * Pick a Conversation's artifacts, one per slug, newest first as saved. An
 * artifact with a dev preview opens the preview.
 */
export function conversationArtifacts(
  detail: ConversationDetailReport | undefined,
): ConversationArtifact[] {
  const bySlug = new Map<string, ConversationArtifact>();
  for (const annotation of detail?.annotations ?? []) {
    if (annotation.kind !== "object" || !isArtifactAnnotation(annotation)) {
      continue;
    }
    const slug = annotation.subject?.id;
    if (!slug || !annotation.url) continue;
    const artifact = bySlug.get(slug) ?? {
      slug,
      title: annotation.title,
      url: annotation.url,
    };
    if (isArtifactPreviewCard(annotation)) artifact.preview ??= annotation;
    bySlug.set(slug, artifact);
  }
  return [...bySlug.values()];
}

/** List the artifacts. A dev preview opens beside the transcript. */
export function ConversationArtifacts(props: {
  artifacts: readonly ConversationArtifact[];
}) {
  const openPreview = use(OpenArtifactPreviewContext);
  return (
    <DetailsSection
      rows={props.artifacts.map((artifact) => {
        const { preview } = artifact;
        return (
          <DetailsRow
            key={artifact.slug}
            icon={<ObjectIcon decorative objectType="web_page" size={16} />}
            title={artifact.title}
            {...(preview && openPreview
              ? { onClick: () => openPreview(preview) }
              : { href: artifact.url })}
          />
        );
      })}
      title="Artifacts"
    />
  );
}
