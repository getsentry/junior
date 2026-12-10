import type { AppContext } from "@/app/context-types";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { JuniorSqlDatabase } from "@/db/db";
import { readArtifact } from "./store";

/** Deferred tool catalog source for artifacts. */
export const ARTIFACTS_TOOL_SOURCE = {
  id: "artifacts",
  description:
    "Create artifacts, and publish or unpublish them at their own URL for people at the company.",
} as const;

/** What the artifact tools need from their run. */
export interface ArtifactToolArgs {
  db: JuniorSqlDatabase;
  /** Domain whose subdomains serve artifacts. */
  domain: string;
  /** The Junior User who runs the Turn, or undefined for no person. */
  resolveUserId(): Promise<string | undefined>;
  workspace: SandboxWorkspace;
}

/** The artifacts domain, when this install hosts artifacts. */
export function artifactsDomain(
  app: Pick<AppContext, "config">,
): string | undefined {
  return app.config.deployment.baseUrl
    ? app.config.artifacts.domain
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
