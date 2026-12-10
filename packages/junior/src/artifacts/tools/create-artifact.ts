import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { artifactSlugStem, reserveArtifact } from "../store";
import {
  ARTIFACTS_TOOL_SOURCE,
  artifactBranch,
  artifactDirectory,
  artifactUrl,
  type ArtifactToolArgs,
} from "../tool-support";

const outputSchema = juniorToolOutputSchema.extend({
  branch: z.string().min(1),
  directory: z.string().min(1),
  repository: z.string().min(1),
  slug: z.string().min(1),
  url: z.string().url(),
});

/**
 * Create a tool that reserves a new artifact for the person who runs the
 * Turn, who becomes its owner.
 *
 * @runBuilt createArtifact
 */
export function createCreateArtifactTool(
  args: Pick<
    ArtifactToolArgs,
    "app" | "domain" | "repository" | "resolveUserId"
  >,
) {
  return zodTool({
    exposure: "deferred",
    source: ARTIFACTS_TOOL_SOURCE,
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      readOnlyHint: false,
    },
    // It only reserves a name. Nothing serves until a publish.
    approvalMode: "approve",
    description:
      "Reserve a new artifact and make the person who asked its owner. Returns its slug, the git repository, branch, and directory for its source, and the URL where it serves once published. Make the branch from the repository's default branch, follow the repository's instructions to build the source, push it, then publish. Only the owner can unpublish it.",
    executionMode: "sequential",
    inputSchema: z
      .object({
        name: z
          .string()
          .min(1)
          .describe(
            "A few words that name the content, such as `ingest latency`. The slug is these words in kebab case plus a random suffix.",
          ),
      })
      .strict(),
    outputSchema,
    async execute({ name }) {
      const stem = artifactSlugStem(name);
      if (!stem) {
        throw new ToolInputError(
          "The name has no letters or digits. Name the content in a few words.",
          { reason: "artifact_name_invalid" },
        );
      }
      const ownerUserId = await args.resolveUserId();
      if (!ownerUserId) {
        throw new ToolInputError(
          "An artifact needs an owner, and no person runs this Turn. A person must ask for the artifact.",
          { reason: "artifact_owner_missing" },
        );
      }
      const slug = await reserveArtifact(args.app.sql, { ownerUserId, stem });
      if (!slug) {
        throw new ToolInputError(
          "Every slug tried for this name is taken. Try again, or use another name.",
          { reason: "artifact_slug_taken" },
        );
      }
      return {
        branch: artifactBranch(slug),
        directory: artifactDirectory(slug),
        repository: args.repository,
        slug,
        url: artifactUrl(args.domain, slug),
      };
    },
  });
}
