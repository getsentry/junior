import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import * as z from "zod";
import { normalizeSandboxPath } from "@/chat/sandbox/file-uploads";
import { SANDBOX_SCRATCH_ROOT } from "@/chat/sandbox/paths";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { juniorArtifactPreviews } from "@/db/schema/artifacts";
import { artifactPreviewSecret, PREVIEW_SECRET_HEADER } from "../preview";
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

/** The port of junior-artifacts' `pnpm dev:preview`. */
const DEV_SERVER_PORT = 5173;
const PID_FILE = `${SANDBOX_SCRATCH_ROOT}/artifact-preview.pid`;
const LOG_FILE = `${SANDBOX_SCRATCH_ROOT}/artifact-preview.log`;
const START_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 1_000;
const MAX_LOG_CHARS = 4_000;

// Each script reads its values from the environment, so nothing is quoted
// into shell text. `setsid` puts the server in its own process group, so a
// later preview stops the whole group.
const STOP_SCRIPT =
  'if [ -f "$PID_FILE" ]; then read -r pid < "$PID_FILE"; kill -- "-$pid" 2>/dev/null || true; rm -f "$PID_FILE"; fi';
const START_SCRIPT =
  'mkdir -p "${PID_FILE%/*}"; setsid nohup pnpm dev:preview > "$LOG_FILE" 2>&1 < /dev/null & echo "$!" > "$PID_FILE"';
// Exit 3 when the server exited; else print the HTTP status, 000 when it
// does not answer yet.
const POLL_SCRIPT =
  'read -r pid < "$PID_FILE" || exit 3; kill -0 "$pid" 2>/dev/null || exit 3; curl --silent --output /dev/null --max-time 5 --header "$SECRET_HEADER" --write-out "%{http_code}" "http://127.0.0.1:$PORT/" || true';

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
  const sh = (cwd: string, script: string, env: Record<string, string>) =>
    workspace.runCommand({
      args: ["-c", script],
      cmd: "sh",
      cwd,
      env: { ...env, LOG_FILE, PID_FILE },
      timeoutMs: GIT_TIMEOUT_MS,
    });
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
      const secret = artifactPreviewSecret(args.app, { sandboxId, slug });
      const host = new URL(artifactPreviewUrl(args.domain, slug)).host;
      await sh(cwd, STOP_SCRIPT, {});
      // The page's comment script talks only to the dashboard that frames
      // it, and dev:preview takes only an https origin.
      const dashboard = URL.parse(args.app.config.deployment.baseUrl ?? "");
      await sh(cwd, START_SCRIPT, {
        JUNIOR_PREVIEW_HOST: host,
        JUNIOR_PREVIEW_SECRET: secret,
        ...(dashboard?.protocol === "https:"
          ? { JUNIOR_DASHBOARD_ORIGIN: dashboard.origin }
          : undefined),
      });
      const pollEnv = {
        PORT: String(DEV_SERVER_PORT),
        SECRET_HEADER: `${PREVIEW_SECRET_HEADER}: ${secret}`,
      };
      const deadline = Date.now() + START_TIMEOUT_MS;
      let answered = false;
      while (!answered && Date.now() < deadline) {
        // Each poll waits for the one before it.
        // oxlint-disable-next-line no-await-in-loop
        const poll = await sh(cwd, POLL_SCRIPT, pollEnv);
        if (poll.exitCode === 3) break;
        answered = /^[23]\d\d$/.test(poll.stdout.trim());
        if (!answered) {
          // oxlint-disable-next-line no-await-in-loop
          await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        }
      }
      if (!answered) {
        const log = await workspace.readFileToBuffer({ path: LOG_FILE });
        const tail = log?.toString("utf8").trim().slice(-MAX_LOG_CHARS);
        throw new ToolInputError(
          `The dev server did not start. Fix the error in its output, then open the preview again.\n${tail || "(no output)"}`,
          { reason: "artifact_preview_not_started" },
        );
      }

      const upstreamUrl = await args.createPreview(DEV_SERVER_PORT);
      const preview = {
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
