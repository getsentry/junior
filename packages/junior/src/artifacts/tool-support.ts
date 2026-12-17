import type { AnnotatedObject } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import {
  ANNOTATION_SUBJECT_KINDS,
  CORE_ANNOTATION_PLUGIN,
} from "@/chat/plugins/annotations";
import { saveObjectAnnotations } from "@/threads/annotation-results";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { JuniorSqlDatabase } from "@/db/db";
import { VERSION_HOST_COMMIT_LENGTH } from "./session";
import { readArtifact } from "./store";

export const GIT_TIMEOUT_MS = 60_000;

export const ARTIFACTS_TOOL_SOURCE = {
  id: "artifacts",
  description:
    "Build a small web page or app, such as an interactive explainer, a diagram to explore, a data explorer, or a prototype, preview it while you build it, and publish or unpublish it at its own URL.",
} as const;

export interface ArtifactToolArgs {
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">;
  threadId: string;
  domain: string;
  repository: string;
  resolveUser(): Promise<{ id: string; name: string } | undefined>;
  runActorCommand: SandboxWorkspace["runCommand"];
  workspace: SandboxWorkspace;
}

export function artifactToolConfig(
  app: Pick<AppContext, "config">,
): { domain: string; repository: string } | undefined {
  const { domain, repository } = app.config.artifacts;
  return app.config.deployment.baseUrl && domain && repository
    ? { domain, repository }
    : undefined;
}

export function artifactUrl(domain: string, slug: string): string {
  return `https://${slug}.${domain}/`;
}

export function artifactVersionUrl(
  domain: string,
  slug: string,
  commitSha: string,
): string {
  return `https://${commitSha.slice(0, VERSION_HOST_COMMIT_LENGTH)}--${slug}.${domain}/`;
}

export function artifactPreviewUrl(domain: string, slug: string): string {
  return `https://dev--${slug}.${domain}/`;
}

export function artifactBranch(slug: string): string {
  return `artifact/${slug}`;
}

export function artifactDirectory(slug: string): string {
  return `artifacts/${slug}`;
}

export function repositoryKey(url: string): string | undefined {
  const scp = /^[^/@\s]+@([^:/\s]+):(.+)$/.exec(url.trim());
  let host: string;
  let repoPath: string;
  if (scp) {
    host = scp[1]!;
    repoPath = scp[2]!;
  } else {
    if (!URL.canParse(url.trim())) return undefined;
    const parsed = new URL(url.trim());
    host = parsed.host;
    repoPath = parsed.pathname;
  }
  const trimmed = repoPath.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  return trimmed ? `${host}/${trimmed}`.toLowerCase() : undefined;
}

export async function requireArtifact(
  db: JuniorSqlDatabase,
  slug: string,
): Promise<{ ownerUserId: string | null; slug: string }> {
  const artifact = await readArtifact(db, slug);
  if (!artifact) {
    throw new ToolInputError(
      `No artifact has the slug ${JSON.stringify(slug)}. Use the slug that createArtifact returned.`,
      { reason: "artifact_not_found" },
    );
  }
  return artifact;
}

export async function annotateArtifact(
  args: Pick<ArtifactToolArgs, "app" | "threadId" | "domain">,
  artifact: {
    action: AnnotatedObject["action"];
    preview?: boolean;
    slug: string;
    title: string;
  },
) {
  const { preview, slug } = artifact;
  return await saveObjectAnnotations(
    args.app,
    args.threadId,
    CORE_ANNOTATION_PLUGIN,
    [
      {
        action: artifact.action,
        key: `${preview ? "artifact-preview" : "artifact"}:${slug}`,
        kind: "object",
        objectType: "web_page",
        subject: {
          id: slug,
          kind: preview
            ? ANNOTATION_SUBJECT_KINDS.artifactPreview
            : ANNOTATION_SUBJECT_KINDS.artifact,
        },
        title: artifact.title,
        url: preview
          ? artifactPreviewUrl(args.domain, slug)
          : artifactUrl(args.domain, slug),
      },
    ],
  );
}

export function pageTitle(
  html: Uint8Array | null | undefined,
): string | undefined {
  if (!html) return undefined;
  // oxlint-disable-next-line junior/no-prompt-tag-matching -- an HTML page
  const match = /<title[^>]*>([^<]*)<\/title>/i.exec(
    new TextDecoder().decode(html),
  );
  return match?.[1]?.trim() || undefined;
}

export async function requireArtifactCheckout(
  args: Pick<ArtifactToolArgs, "repository" | "workspace">,
  cwd: string,
): Promise<string> {
  const git = (gitArgs: string[]) =>
    args.workspace.runCommand({
      args: ["-C", cwd, ...gitArgs],
      cmd: "git",
      timeoutMs: GIT_TIMEOUT_MS,
    });
  const head = await git(["rev-parse", "HEAD"]);
  if (head.exitCode !== 0) {
    throw new ToolInputError(
      `${cwd} is not a git checkout. Clone ${args.repository}, and call this tool with the path of that clone.`,
      { reason: "artifact_checkout_missing" },
    );
  }
  const origin = await git(["config", "--get", "remote.origin.url"]);
  const originKey =
    origin.exitCode === 0 ? repositoryKey(origin.stdout) : undefined;
  if (!originKey || originKey !== repositoryKey(args.repository)) {
    throw new ToolInputError(
      `The origin of ${cwd} is ${originKey ?? "not set"}, not ${args.repository}. Clone ${args.repository}, and call this tool with the path of that clone.`,
      { reason: "artifact_checkout_wrong_repository" },
    );
  }
  return head.stdout.trim();
}
