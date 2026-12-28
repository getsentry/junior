import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { CORE_ANNOTATION_PLUGIN } from "@/chat/object-cards/annotation-subject";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { removedCardSchema } from "@/threads/cards";
import { openArtifactCheckout } from "../checkout";
import { publishArtifactCheckout, type ArtifactPublishArgs } from "../publish";
import {
  ARTIFACTS_TOOL_SOURCE,
  artifactPreviewCardKey,
  artifactUrl,
  requireArtifact,
} from "../tool-support";

const outputSchema = juniorToolOutputSchema.extend({
  commit_sha: z.string().min(1),
  files: z.number().int().positive(),
  objectCards: z.array(ownedObjectAnnotationSchema),
  removedCards: z.array(removedCardSchema),
  slug: z.string().min(1),
  url: z.string().url(),
});

/** @runBuilt publishArtifact */
export function createPublishArtifactTool(args: ArtifactPublishArgs) {
  return zodTool({
    exposure: "deferred",
    source: ARTIFACTS_TOOL_SOURCE,
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    },
    approvalMode: "review",
    description:
      "Commit the changes in the artifact's directory in the sandbox's checkout of the artifacts repository, merge in the latest default branch and commits pushed by others, run the repository's publish checks, push the artifact's branch, build it, and serve that build at the artifact's URL. A failed step stops the publish and returns its output. Returns the URL and the commit it serves.",
    guardian: ({ slug }) => ({
      target: { ref: `artifact ${slug}`, audience: "internal" },
    }),
    describeProposal: ({ slug }) => `Publish artifact ${slug}.`,
    inputSchema: z
      .object({
        slug: z.string().min(1).describe("Slug of the artifact to publish."),
        message: z
          .string()
          .min(1)
          .describe(
            "Commit message for the uncommitted changes, which also names this version in the artifact's history. Unused when there are none.",
          ),
      })
      .strict(),
    outputSchema,
    async execute({ message, slug }) {
      await requireArtifact(args.app.sql, slug);
      const cwd = await openArtifactCheckout(args);
      const result = await publishArtifactCheckout(args, {
        cwd,
        message,
        slug,
      });
      return {
        commit_sha: result.commitSha,
        files: result.files,
        objectCards: result.objectCards,
        removedCards: [
          { plugin: CORE_ANNOTATION_PLUGIN, key: artifactPreviewCardKey(slug) },
        ],
        slug,
        url: artifactUrl(args.domain, slug),
      };
    },
  });
}
