import type { ThreadDetailReport } from "@sentry/junior/api/schema";
import { use } from "react";

import { ObjectIcon } from "../components/ObjectIcon";
import {
  type ArtifactPreviewCard,
  isArtifactPreviewCard,
  isPublishedArtifactCard,
  OpenArtifactPreviewContext,
} from "./ArtifactPreviewPanel";
import { DetailsRow, DetailsSection } from "./DetailsList";

type ThreadAnnotation = NonNullable<ThreadDetailReport["annotations"]>[number];

type ThreadArtifact = {
  card?: ArtifactPreviewCard;
  slug: string;
  title: string;
  url: string;
};

export function isArtifactAnnotation(annotation: ThreadAnnotation): boolean {
  return (
    annotation.kind === "object" &&
    annotation.plugin === "junior" &&
    (annotation.subject?.kind === "artifact" ||
      annotation.subject?.kind === "artifact_preview")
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
    if (isArtifactPreviewCard(annotation)) artifact.card = annotation;
    else if (isPublishedArtifactCard(annotation)) artifact.card ??= annotation;
    bySlug.set(slug, artifact);
  }
  return [...bySlug.values()];
}

export function ThreadArtifacts(props: {
  all?: boolean;
  artifacts: readonly ThreadArtifact[];
  onShowAll?: () => void;
}) {
  const openPreview = use(OpenArtifactPreviewContext);
  const rows = props.artifacts.map((artifact) => {
    const { card } = artifact;
    return (
      <DetailsRow
        key={artifact.slug}
        icon={<ObjectIcon decorative objectType="web_page" size={16} />}
        title={artifact.title}
        {...(card && openPreview
          ? { onClick: () => openPreview(card) }
          : { href: artifact.url })}
      />
    );
  });
  if (props.all) {
    return (
      <ul aria-label="Artifacts" className="-mx-1.5 my-0 grid list-none p-0">
        {rows.map((row) => (
          <li key={row.key}>{row}</li>
        ))}
      </ul>
    );
  }
  return (
    <DetailsSection onShowAll={props.onShowAll} rows={rows} title="Artifacts" />
  );
}
