import type { ThreadDetailReport } from "@sentry/junior/api/schema";
import { use } from "react";

import { ObjectIcon } from "../components/ObjectIcon";
import {
  type ArtifactPreviewCard,
  isArtifactPreviewCard,
  OpenArtifactPreviewContext,
} from "./ArtifactPreviewPanel";
import { DetailsRow, DetailsSection } from "./DetailsList";
import { THREAD_PREVIEW_PARAM } from "./threadRoutes";

type ThreadAnnotation = NonNullable<ThreadDetailReport["annotations"]>[number];

type ThreadArtifact = {
  preview?: ArtifactPreviewCard;
  slug: string;
  threadRoute?: string;
  title: string;
  url: string;
};

export function isArtifactAnnotation(annotation: ThreadAnnotation): boolean {
  return (
    annotation.kind === "object" &&
    annotation.plugin === "junior" &&
    (annotation.subject?.kind === "artifact" ||
      annotation.subject?.kind === "artifact_preview" ||
      annotation.subject?.kind === "artifact_thread")
  );
}

export function threadArtifacts(
  detail: ThreadDetailReport | undefined,
): ThreadArtifact[] {
  const bySlug = new Map<string, ThreadArtifact>();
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
    if (annotation.subject?.kind === "artifact_thread") {
      const params = new URLSearchParams({ [THREAD_PREVIEW_PARAM]: slug });
      artifact.threadRoute = `${new URL(annotation.url).pathname}?${params}`;
    }
    bySlug.set(slug, artifact);
  }
  return [...bySlug.values()];
}

export function ThreadArtifacts(props: {
  artifacts: readonly ThreadArtifact[];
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
            {...(artifact.threadRoute
              ? { to: artifact.threadRoute }
              : preview && openPreview
                ? { onClick: () => openPreview(preview) }
                : { href: artifact.url })}
          />
        );
      })}
      title="Artifacts"
    />
  );
}
