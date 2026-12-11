import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import * as z from "zod";
import { normalizeSandboxPath } from "@/chat/sandbox/file-uploads";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { juniorArtifactPreviews } from "@/db/schema/artifacts";
import {
  DEV_SERVER_PORT,
  pollPreviewServer,
  type PreviewServerPoll,
  previewServerLog,
  startPreviewServer,
} from "../preview-server";
import {
  annotateArtifact,
  ARTIFACTS_TOOL_SOURCE,
  artifactDirectory,
  artifactBranch,
  artifactPreviewUrl,
  GIT_TIMEOUT_MS,
  pageTitle,
  requireArtifact,
  requireArtifactCheckout,
  type ArtifactToolArgs,
} from "../tool-support";

const START_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 1_000;

const outputSchema = juniorToolOutputSchema.extend({
  objectCards: z.array(ownedObjectAnnotationSchema),
  slug: z.string().min(1),
  url: z.string().url(),
});

/**
 * Create a tool that starts the dev server of an artifact's checkout in the
 * Sandbox and serves it at the artifact's dev preview URL.
 *
 * @runBuilt openArtifactPreview
 */
export function createOpenArtifactPreviewTool(
  args: ArtifactToolArgs & {
    activeSandboxId(): Promise<string>;
    createPreview(port: number): Promise<string>;
  },
) {
  const { workspace } = args;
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
      "Start the dev server of an artifact's checkout in the sandbox and serve it at the artifact's dev preview URL, for the people who can read this conversation. The preview shows the checkout as it is, so changes need no commit, and an open page updates as files change. Calling it again restarts the server. The preview stops when the sandbox stops. Install the checkout's dependencies first.",
    // Everyone who can read this Conversation can open the preview.
    guardian: ({ slug }) => ({
      target: { ref: `artifact ${slug} dev preview`, audience: "internal" },
    }),
    describeProposal: ({ slug }) => `Open a dev preview of artifact ${slug}.`,
    executionMode: "sequential",
    inputSchema: z
      .object({
        slug: z.string().min(1).describe("Slug of the artifact to preview."),
        path: z
          .string()
          .min(1)
          .describe(
            "Sandbox path of a checkout of the artifacts repository that createArtifact returned, on the artifact's branch.",
          ),
      })
      .strict(),
    outputSchema,
    async execute({ slug, path: checkoutPath }) {
      await requireArtifact(args.app.sql, slug);
      const cwd = normalizeSandboxPath(checkoutPath);
      await requireArtifactCheckout(args, cwd, slug);
      const branch = artifactBranch(slug);
      const current = await workspace.runCommand({
        args: ["rev-parse", "--abbrev-ref", "HEAD"],
        cmd: "git",
        cwd,
        timeoutMs: GIT_TIMEOUT_MS,
      });
      // The dev server serves the artifact of the checked-out branch.
      if (current.stdout.trim() !== branch) {
        throw new ToolInputError(
          `${cwd} is on ${current.stdout.trim() || "no branch"}, not ${branch}. Check out ${branch}, then open the preview.`,
          { reason: "artifact_checkout_wrong_branch" },
        );
      }

      const sandboxId = await args.activeSandboxId();
      const server = { cwd, domain: args.domain, sandboxId, slug };
      await startPreviewServer(args.app, workspace, server);
      const deadline = Date.now() + START_TIMEOUT_MS;
      let poll: PreviewServerPoll = "starting";
      while (poll === "starting" && Date.now() < deadline) {
        // Each poll waits for the one before it.
        // oxlint-disable-next-line no-await-in-loop
        poll = await pollPreviewServer(args.app, workspace, server);
        if (poll === "starting") {
          // oxlint-disable-next-line no-await-in-loop
          await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        }
      }
      if (poll !== "answers") {
        throw new ToolInputError(
          `The dev server did not start. Fix the error in its output, then open the preview again.\n${await previewServerLog(workspace)}`,
          { reason: "artifact_preview_not_started" },
        );
      }

      const upstreamUrl = await args.createPreview(DEV_SERVER_PORT);
      const preview = {
        checkoutPath: cwd,
        conversationId: args.conversationId,
        sandboxId,
        updatedAt: new Date(),
        upstreamUrl,
      };
      const db = args.app.sql.db();
      const [existing] = await db
        .select({ slug: juniorArtifactPreviews.slug })
        .from(juniorArtifactPreviews)
        .where(eq(juniorArtifactPreviews.slug, slug));
      await db
        .insert(juniorArtifactPreviews)
        .values({ ...preview, slug })
        .onConflictDoUpdate({
          set: preview,
          target: juniorArtifactPreviews.slug,
        });
      const index = await workspace.readFileToBuffer({
        cwd,
        path: `${artifactDirectory(slug)}/index.html`,
      });
      const objectCards = await annotateArtifact(args, {
        action: existing ? "changed" : "created",
        preview: true,
        slug,
        title: pageTitle(index) ?? slug,
      });
      return {
        objectCards,
        slug,
        url: artifactPreviewUrl(args.domain, slug),
      };
    },
  });
}
