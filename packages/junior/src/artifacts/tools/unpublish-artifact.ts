import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { unpublishArtifact } from "../store";
import {
  ARTIFACTS_TOOL_SOURCE,
  requireArtifact,
  type ArtifactToolArgs,
} from "../tool-support";

const outputSchema = juniorToolOutputSchema.extend({
  published: z.literal(false),
  slug: z.string().min(1),
});

/**
 * Create a tool that stops serving an artifact. Only its owner can.
 *
 * @runBuilt unpublishArtifact
 */
export function createUnpublishArtifactTool(
  args: Pick<ArtifactToolArgs, "app" | "resolveUserId">,
) {
  return zodTool({
    exposure: "deferred",
    source: ARTIFACTS_TOOL_SOURCE,
    annotations: {
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    },
    approvalMode: "review",
    description:
      "Stop serving an artifact, so its URL shows nothing. Only its owner can unpublish it. Its source and versions stay, so a later publish serves it again.",
    // Everyone who could open the URL loses access.
    guardian: ({ slug }) => ({
      target: { ref: `artifact ${slug}`, audience: "internal" },
    }),
    describeProposal: ({ slug }) => `Unpublish artifact ${slug}.`,
    executionMode: "sequential",
    inputSchema: z
      .object({
        slug: z.string().min(1).describe("Slug of the artifact to unpublish."),
      })
      .strict(),
    outputSchema,
    async execute({ slug }) {
      const artifact = await requireArtifact(args.app.sql, slug);
      const userId = await args.resolveUserId();
      if (!userId || artifact.ownerUserId !== userId) {
        throw new ToolInputError(
          `Only the owner of artifact ${slug} can unpublish it. Ask them to.`,
          { reason: "artifact_not_owner" },
        );
      }
      await unpublishArtifact(args.app.sql, slug);
      return { published: false as const, slug };
    },
  });
}
