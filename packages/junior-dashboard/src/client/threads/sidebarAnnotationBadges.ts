import type { ThreadDetailReport } from "@sentry/junior/api/schema";

export type SidebarAnnotation = NonNullable<
  ThreadDetailReport["sidebarAnnotations"]
>[number];

export type SidebarAnnotationBadgeGroup = {
  label: string;
  annotations: SidebarAnnotation[];
};

export const MAX_LABELED_SIDEBAR_ANNOTATION_GROUPS = 2;

export type SidebarAnnotationBadgeProjection = {
  groups: SidebarAnnotationBadgeGroup[];
  labeledGroups: SidebarAnnotationBadgeGroup[];
  overflowGroupCount: number;
};

function groupSidebarAnnotationsByLabel(
  annotations: SidebarAnnotation[],
): SidebarAnnotationBadgeGroup[] {
  const groups = new Map<string, SidebarAnnotation[]>();
  const order: string[] = [];
  for (const annotation of annotations) {
    const current = groups.get(annotation.label);
    if (!current) {
      groups.set(annotation.label, [annotation]);
      order.push(annotation.label);
      continue;
    }
    current.push(annotation);
  }
  return order.map((label) => ({
    label,
    annotations: groups.get(label) ?? [],
  }));
}

export function projectSidebarAnnotationBadges(
  annotations: SidebarAnnotation[],
): SidebarAnnotationBadgeProjection {
  const groups = groupSidebarAnnotationsByLabel(annotations);
  return {
    groups,
    labeledGroups: groups.slice(0, MAX_LABELED_SIDEBAR_ANNOTATION_GROUPS),
    overflowGroupCount: Math.max(
      0,
      groups.length - MAX_LABELED_SIDEBAR_ANNOTATION_GROUPS,
    ),
  };
}
