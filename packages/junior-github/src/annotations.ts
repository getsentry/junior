import type {
  AnnotationPrefix,
  ThreadSidebarAnnotation,
  LiveAnnotation,
  ObjectAnnotation,
  SavedObjectAnnotation,
} from "@sentry/junior-plugin-api";
import { GITHUB_INBOX_SUBJECTS } from "./inbox-subjects.js";

function githubObjectType(annotation: LiveAnnotation): "task" | "code_change" {
  if (
    annotation.objectType === "task" ||
    annotation.objectType === "code_change"
  ) {
    return annotation.objectType;
  }
  return annotation.url &&
    /^\/[^/]+\/[^/]+\/pull\/\d+(?:\/|$)/.test(new URL(annotation.url).pathname)
    ? "code_change"
    : "task";
}

function repositoryName(annotation: LiveAnnotation): string | undefined {
  try {
    const [, , repo] = new URL(annotation.url ?? "").pathname.split("/");
    return repo || undefined;
  } catch {
    return undefined;
  }
}

export function githubSidebarAnnotations(
  annotations: LiveAnnotation[],
): ThreadSidebarAnnotation[] {
  return annotations
    .flatMap((annotation) => {
      const label = repositoryName(annotation);
      if (!label) return [];
      const sidebar: ThreadSidebarAnnotation = {
        objectType: githubObjectType(annotation),
        key: annotation.key,
        label,
      };
      if (annotation.kind === "object") {
        if (annotation.status) sidebar.status = annotation.status;
        sidebar.title = annotation.title;
        if (annotation.facts?.type === "code_change") {
          const image = annotation.facts.previewImageUrls?.[0];
          if (image) sidebar.imageUrl = image;
        }
      }
      if (annotation.url) sidebar.url = annotation.url;
      return [{ annotation: sidebar, updatedAt: annotation.updatedAt }];
    })
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .map(({ annotation }) => annotation);
}

function repositoryPrefix(repo: string): AnnotationPrefix {
  return { key: `${repo.toLowerCase()}#`, url: `https://github.com/${repo}/` };
}

export function githubObjectKey(repo: string, number: number): string {
  return `${repositoryPrefix(repo).key}${number}`;
}

export function githubRepositoryMove(from: string, to: string) {
  return { from: repositoryPrefix(from), to: repositoryPrefix(to) };
}

type RepositoryRename = readonly [from: string, to: string];

export function orderRepositoryRenames(renames: Iterable<RepositoryRename>): {
  cyclic: RepositoryRename[];
  ordered: RepositoryRename[];
} {
  const pending = [...renames];
  const ordered: RepositoryRename[] = [];
  for (;;) {
    const sources = new Set(pending.map(([from]) => from.toLowerCase()));
    const next = pending.findIndex(([, to]) => !sources.has(to.toLowerCase()));
    if (next < 0) return { cyclic: pending, ordered };
    ordered.push(...pending.splice(next, 1));
  }
}

function currentRepository(url: string, repo: string): string {
  const parsed = URL.parse(url);
  const [owner, name] =
    parsed?.hostname === "github.com"
      ? parsed.pathname.split("/").filter(Boolean)
      : [];
  return owner && name ? `${owner}/${name}` : repo;
}

export function githubAnnotatedObject(input: {
  repo: string;
  number: number;
  id?: string | undefined;
  title: string;
  url: string;
  objectType: "task" | "code_change";
}): SavedObjectAnnotation {
  return {
    kind: "object",
    key: githubObjectKey(
      currentRepository(input.url, input.repo),
      input.number,
    ),
    ...(input.id
      ? {
          subject: {
            id: input.id,
            kind:
              input.objectType === "code_change"
                ? GITHUB_INBOX_SUBJECTS.pullRequest
                : GITHUB_INBOX_SUBJECTS.issue,
          },
        }
      : undefined),
    title: input.title.slice(0, 512),
    url: input.url,
    objectType: input.objectType,
  };
}

export function githubObjectCard(input: {
  repo: string;
  number: number;
  id?: number | undefined;
  title: string;
  url: string;
  objectType: "task" | "code_change";
  status: string;
  facts?: ObjectAnnotation["facts"] | undefined;
  sourceUpdatedAt?: string | undefined;
  description?: string | undefined;
}): ObjectAnnotation {
  return {
    kind: "object",
    key: githubObjectKey(input.repo, input.number),
    ...(input.id
      ? {
          subject: {
            id: String(input.id),
            kind:
              input.objectType === "code_change"
                ? GITHUB_INBOX_SUBJECTS.pullRequest
                : GITHUB_INBOX_SUBJECTS.issue,
          },
        }
      : undefined),
    label: `${input.repo}#${input.number}`,
    title: input.title.slice(0, 512),
    url: input.url,
    objectType: input.objectType,
    status: input.status,
    displayType: input.objectType === "code_change" ? "Pull request" : "Issue",
    facts: input.facts,
    description: input.description,
    sourceUpdatedAt: input.sourceUpdatedAt,
  };
}
