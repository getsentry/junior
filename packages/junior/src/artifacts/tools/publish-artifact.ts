import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { normalizeSandboxPath } from "@/chat/sandbox/file-uploads";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { publishArtifactCheckout, type ArtifactPublishArgs } from "../publish";
import {
  ARTIFACTS_TOOL_SOURCE,
  artifactUrl,
  requireArtifact,
  requireArtifactCheckout,
} from "../tool-support";

const outputSchema = juniorToolOutputSchema.extend({
  commit_sha: z.string().min(1),
  files: z.number().int().positive(),
  objectCards: z.array(ownedObjectAnnotationSchema),
  slug: z.string().min(1),
  url: z.string().url(),
});

/**
 * Create a tool that builds the pushed commit of an artifact's checkout and
 * makes it the artifact's published version.
 *
 * @runBuilt publishArtifact
 */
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
      "Commit the changes in an artifact's checkout, merge in the latest default branch and commits pushed by others, run the repository's publish checks, push the artifact's branch, build it, and serve that build at the artifact's URL. A failed step stops the publish and returns its output. Returns the URL and the commit it serves.",
    // Anyone who can sign in to the dashboard can open the URL.
    guardian: ({ slug }) => ({
      target: { ref: `artifact ${slug}`, audience: "internal" },
    }),
    describeProposal: ({ slug }) => `Publish artifact ${slug}.`,
    inputSchema: z
      .object({
        slug: z.string().min(1).describe("Slug of the artifact to publish."),
        path: z
          .string()
          .min(1)
          .describe(
            "Sandbox path of a checkout of the artifacts repository, on the artifact's branch when it has uncommitted changes.",
          ),
        message: z
          .string()
          .min(1)
          .describe(
            "Commit message for the uncommitted changes, which also names this version in the artifact's history. Unused when there are none.",
          ),
      })
      .strict(),
    outputSchema,
    async execute({ message, slug, path: checkoutPath }) {
      await requireArtifact(args.app.sql, slug);
      const cwd = normalizeSandboxPath(checkoutPath);
      await requireArtifactCheckout(args, cwd);
      const result = await publishArtifactCheckout(args, {
        cwd,
        message,
        slug,
      });
      return {
        commit_sha: result.commitSha,
        files: result.files,
        objectCards: result.objectCards,
        slug,
        url: artifactUrl(args.domain, slug),
      };
    },
  });
}
