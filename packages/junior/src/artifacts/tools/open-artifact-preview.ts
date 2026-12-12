import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { normalizeSandboxPath } from "@/chat/sandbox/file-uploads";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool } from "@/chat/tool-support/zod-tool";
import {
  installDependencies,
  updateArtifactBranch,
  withCommandEnv,
} from "../checkout";
import { openPreview, type PreviewToolArgs } from "../open-preview";
import {
  ARTIFACTS_TOOL_SOURCE,
  requireArtifact,
  requireArtifactCheckout,
} from "../tool-support";

const outputSchema = juniorToolOutputSchema.extend({
  objectCards: z.array(ownedObjectAnnotationSchema),
  slug: z.string().min(1),
  url: z.string().url(),
});

/**
 * Create a tool that brings an artifact's checkout up to date, starts its
 * dev server in the Sandbox, and serves it at the artifact's dev preview URL.
 *
 * @runBuilt openArtifactPreview
 */
export function createOpenArtifactPreviewTool(args: PreviewToolArgs) {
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
    // Merges, so it needs the git identity that plugins set.
    runsCommands: true,
    description:
      "Check out an artifact's branch, merge in the latest default branch and commits pushed by others, install dependencies, and serve its dev server at the dev preview URL for the people who can read this conversation. A checkout with uncommitted changes on the branch is served as it is. The page updates as files change, with no commit. Calling it again restarts the server. The preview stops when the sandbox stops.",
    // Everyone who can read this Conversation can open the preview.
    guardian: ({ slug }) => ({
      target: { ref: `artifact ${slug} dev preview`, audience: "internal" },
    }),
    describeProposal: ({ slug }) => `Open a dev preview of artifact ${slug}.`,
    inputSchema: z
      .object({
        slug: z.string().min(1).describe("Slug of the artifact to preview."),
        path: z
          .string()
          .min(1)
          .describe(
            "Sandbox path of a checkout of the artifacts repository, on any branch.",
          ),
      })
      .strict(),
    outputSchema,
    async execute({ slug, path: checkoutPath }, { commandEnv }) {
      const workspace = withCommandEnv(args.workspace, commandEnv);
      await requireArtifact(args.app.sql, slug);
      const cwd = normalizeSandboxPath(checkoutPath);
      await requireArtifactCheckout(args, cwd);
      await updateArtifactBranch(workspace, cwd, slug);
      await installDependencies(workspace, cwd);
      return { ...(await openPreview(args, { cwd, slug })), slug };
    },
  });
}
