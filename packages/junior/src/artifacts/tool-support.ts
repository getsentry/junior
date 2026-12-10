import type { AppContext } from "@/app/context-types";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { JuniorSqlDatabase } from "@/db/db";
import { readArtifact } from "./store";

/** Deferred tool catalog source for artifacts. */
export const ARTIFACTS_TOOL_SOURCE = {
  id: "artifacts",
  description:
    "Build a small web page or app, such as an interactive explainer, a diagram to explore, a data explorer, or a prototype, and publish or unpublish it at its own URL.",
} as const;

/** What the artifact tools need from their run. */
export interface ArtifactToolArgs {
  db: JuniorSqlDatabase;
  /** Domain whose subdomains serve artifacts. */
  domain: string;
  /** Git URL of the repository that holds artifact source. */
  repository: string;
  /** The Junior User who runs the Turn, or undefined for no person. */
  resolveUserId(): Promise<string | undefined>;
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
