import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool } from "@/chat/tool-support/zod-tool";
import {
  installDependencies,
  openArtifactCheckout,
  updateArtifactBranch,
} from "../checkout";
import { openPreview, type PreviewToolArgs } from "../open-preview";
import {
  ARTIFACTS_TOOL_SOURCE,
  artifactDirectory,
  requireArtifact,
} from "../tool-support";

const outputSchema = juniorToolOutputSchema.extend({
  directory: z.string().min(1),
  objectCards: z.array(ownedObjectAnnotationSchema),
  slug: z.string().min(1),
  url: z.string().url(),
});

/** @runBuilt openArtifactPreview */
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
    description:
      "Check out an artifact's branch in the sandbox's checkout of the artifacts repository, cloning it if missing, merge in the latest default branch and others' pushes, install dependencies, and serve its dev server at the dev preview URL for people who can read this conversation. Uncommitted changes are served as they are; a clean checkout first gets the unpublished changes that each Turn saves. The page updates as files change. A second call restarts it; it stops with the sandbox. Returns the source directory.",
    guardian: ({ slug }) => ({
      target: { ref: `artifact ${slug} dev preview`, audience: "internal" },
    }),
    describeProposal: ({ slug }) => `Open a dev preview of artifact ${slug}.`,
    inputSchema: z
      .object({
        slug: z.string().min(1).describe("Slug of the artifact to preview."),
      })
      .strict(),
    outputSchema,
    async execute({ slug }) {
      await requireArtifact(args.app.sql, slug);
      const cwd = await openArtifactCheckout(args);
      await updateArtifactBranch(args, cwd, slug, { applyDraft: true });
      await installDependencies(args, cwd);
      return {
        ...(await openPreview(args, { cwd, slug })),
        directory: `${cwd}/${artifactDirectory(slug)}`,
        slug,
      };
    },
  });
}
