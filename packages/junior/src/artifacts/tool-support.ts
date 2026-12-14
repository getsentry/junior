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

/** Timeout of one git command in an artifact checkout. */
export const GIT_TIMEOUT_MS = 60_000;

/** Deferred tool catalog source for artifacts. */
export const ARTIFACTS_TOOL_SOURCE = {
  id: "artifacts",
  description:
    "Build a small web page or app, such as an interactive explainer, a diagram to explore, a data explorer, or a prototype, preview it while you build it, and publish or unpublish it at its own URL.",
} as const;

/** What the artifact tools need from their run. */
export interface ArtifactToolArgs {
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">;
  /** The Conversation that the tools annotate. */
  conversationId: string;
  /** Domain whose subdomains serve artifacts. */
  domain: string;
  /** Git URL of the repository that holds artifact source. */
  repository: string;
  /** The Junior User who runs the Turn, or undefined for no person. */
  resolveUser(): Promise<{ id: string; name: string } | undefined>;
  /** Run a git step for the Actor, so its commits carry their identity. */
  runActorCommand: SandboxWorkspace["runCommand"];
  workspace: SandboxWorkspace;
}

/** Where artifacts serve and keep source, when this install has the tools. */
export function artifactToolConfig(
  app: Pick<AppContext, "config">,
): { domain: string; repository: string } | undefined {
  const { domain, repository } = app.config.artifacts;
  return app.config.deployment.baseUrl && domain && repository
    ? { domain, repository }
    : undefined;
}

/** The URL where an artifact's published version serves. */
export function artifactUrl(domain: string, slug: string): string {
  return `https://${slug}.${domain}/`;
}

/** The URL where one saved version of an artifact serves. */
export function artifactVersionUrl(
  domain: string,
  slug: string,
  commitSha: string,
): string {
  return `https://${commitSha.slice(0, VERSION_HOST_COMMIT_LENGTH)}--${slug}.${domain}/`;
}

/** The URL where an artifact's dev preview serves. */
export function artifactPreviewUrl(domain: string, slug: string): string {
  return `https://dev--${slug}.${domain}/`;
}

/** The git branch that holds an artifact's source. */
export function artifactBranch(slug: string): string {
  return `artifact/${slug}`;
}

/** The directory of an artifact's source, relative to the checkout root. */
export function artifactDirectory(slug: string): string {
  return `artifacts/${slug}`;
}

/**
 * Host and path of a git URL, lowercased and without credentials or `.git`,
 * so the https and scp-style forms of one repository compare equal.
 */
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

/** Read an artifact, or throw a repairable error when the slug is unknown. */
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

/**
 * Record that the Conversation published an artifact, by its slug, so it
 * shows as a card and in Linked work. Returns the cards for the result.
 */
export async function annotateArtifact(
  args: Pick<ArtifactToolArgs, "app" | "conversationId" | "domain">,
  artifact: {
    action: AnnotatedObject["action"];
    /** The card is the dev preview, not the published version. */
    preview?: boolean;
    slug: string;
    title: string;
  },
) {
  const { preview, slug } = artifact;
  return await saveObjectAnnotations(
    args.app,
    args.conversationId,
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

/** The `<title>` of an HTML page, or undefined when it has none. */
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

/**
 * Check that `cwd` is a git checkout of the artifacts repository, and return
 * its HEAD commit. Throws a repairable error otherwise.
 */
export async function requireArtifactCheckout(
  args: Pick<ArtifactToolArgs, "repository" | "workspace">,
  cwd: string,
): Promise<string> {
  const git = (gitArgs: string[]) =>
    args.workspace.runCommand({
      args: gitArgs,
      cmd: "git",
      cwd,
      timeoutMs: GIT_TIMEOUT_MS,
    });
  const head = await git(["rev-parse", "HEAD"]);
  if (head.exitCode !== 0) {
    throw new ToolInputError(
      `${cwd} is not a git checkout. Set path to a checkout of ${args.repository}.`,
      { reason: "artifact_checkout_missing" },
    );
  }
  // The configured URL, not one that `insteadOf` rewrites.
  const origin = await git(["config", "--get", "remote.origin.url"]);
  // The key drops credentials, so the error never shows a token.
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
