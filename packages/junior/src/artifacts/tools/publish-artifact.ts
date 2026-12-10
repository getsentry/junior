import path from "node:path";
import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { normalizeSandboxPath } from "@/chat/sandbox/file-uploads";
import type { SandboxCommandResult } from "@/chat/sandbox/workspace";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { mapBounded } from "@/fan-out";
import { publishArtifactVersion, readPublishedCommit } from "../store";
import {
  ARTIFACTS_TOOL_SOURCE,
  annotateArtifact,
  artifactBranch,
  artifactDirectory,
  artifactUrl,
  repositoryKey,
  requireArtifact,
  type ArtifactToolArgs,
} from "../tool-support";
import { uploadArtifactFiles, type BuiltFile } from "../upload";

const BUILD_TIMEOUT_MS = 5 * 60_000;
const GIT_TIMEOUT_MS = 60_000;
// Long build logs keep their end, where the error is.
const MAX_LOG_CHARS = 4_000;

const outputSchema = juniorToolOutputSchema.extend({
  commit_sha: z.string().min(1),
  files: z.number().int().positive(),
  objectCards: z.array(ownedObjectAnnotationSchema),
  slug: z.string().min(1),
  url: z.string().url(),
});

function logTail(result: SandboxCommandResult): string {
  return `${result.stdout}\n${result.stderr}`.trim().slice(-MAX_LOG_CHARS);
}

// The page title names the artifact on its card, else the slug does.
function pageTitle(html: Uint8Array | undefined): string | undefined {
  if (!html) return undefined;
  // oxlint-disable-next-line junior/no-prompt-tag-matching -- an HTML page
  const match = /<title[^>]*>([^<]*)<\/title>/i.exec(
    new TextDecoder().decode(html),
  );
  return match?.[1]?.trim() || undefined;
}

function stalePublish(branch: string) {
  return new ToolInputError(
    `A newer commit of ${branch} is published. Fetch and merge origin/${branch}, push, then publish again.`,
    { reason: "artifact_publish_stale" },
  );
}

/**
 * Create a tool that builds the pushed commit of an artifact's checkout and
 * makes it the artifact's published version.
 *
 * @runBuilt publishArtifact
 */
export function createPublishArtifactTool(
  args: ArtifactToolArgs & { storage: Pick<AttachmentStorage, "put"> },
) {
  const { workspace } = args;
  const run = (
    cwd: string,
    cmd: string,
    cmdArgs: string[],
    timeoutMs: number,
  ) => workspace.runCommand({ args: cmdArgs, cmd, cwd, timeoutMs });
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
      "Build an artifact from its checkout and serve that build at the artifact's URL. The checkout must be on the artifact's branch, with every change committed and pushed, so the published version always matches a commit. Returns the URL and the commit it serves.",
    // Anyone who can sign in to the dashboard can open the URL.
    guardian: ({ slug }) => ({
      target: { ref: `artifact ${slug}`, audience: "internal" },
    }),
    describeProposal: ({ slug }) => `Publish artifact ${slug}.`,
    executionMode: "sequential",
    inputSchema: z
      .object({
        slug: z.string().min(1).describe("Slug of the artifact to publish."),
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
      const branch = artifactBranch(slug);

      const head = await run(cwd, "git", ["rev-parse", "HEAD"], GIT_TIMEOUT_MS);
      if (head.exitCode !== 0) {
        throw new ToolInputError(
          `${cwd} is not a git checkout. Set path to a checkout of ${args.repository}.`,
          { reason: "artifact_checkout_missing" },
        );
      }
      // The configured URL, not one that `insteadOf` rewrites.
      const origin = await run(
        cwd,
        "git",
        ["config", "--get", "remote.origin.url"],
        GIT_TIMEOUT_MS,
      );
      // The key drops credentials, so the error never shows a token.
      const originKey =
        origin.exitCode === 0 ? repositoryKey(origin.stdout) : undefined;
      if (!originKey || originKey !== repositoryKey(args.repository)) {
        throw new ToolInputError(
          `The origin of ${cwd} is ${originKey ?? "not set"}, not ${args.repository}. Clone ${args.repository}, check out ${branch}, and publish from there.`,
          { reason: "artifact_checkout_wrong_repository" },
        );
      }
      const commitSha = head.stdout.trim();
      const status = await run(
        cwd,
        "git",
        ["status", "--porcelain"],
        GIT_TIMEOUT_MS,
      );
      if (status.exitCode !== 0 || status.stdout.trim()) {
        throw new ToolInputError(
          `${cwd} has uncommitted changes. Commit and push them to ${branch}, then publish.`,
          { reason: "artifact_checkout_dirty" },
        );
      }
      // The published version must match a commit that git keeps.
      const remote = await run(
        cwd,
        "git",
        ["ls-remote", "origin", `refs/heads/${branch}`],
        GIT_TIMEOUT_MS,
      );
      if (remote.stdout.split(/\s/, 1)[0] !== commitSha) {
        throw new ToolInputError(
          `${branch} on origin is not at HEAD (${commitSha}). Push HEAD to ${branch}, then publish.`,
          { reason: "artifact_not_pushed" },
        );
      }
      const directory = artifactDirectory(slug);
      const layout = await run(cwd, "test", ["-d", directory], GIT_TIMEOUT_MS);
      if (layout.exitCode !== 0) {
        throw new ToolInputError(
          `${cwd} has no ${directory}. Check out ${branch} there.`,
          { reason: "artifact_checkout_wrong_branch" },
        );
      }

      const build = await run(cwd, "pnpm", ["build:publish"], BUILD_TIMEOUT_MS);
      if (build.exitCode !== 0) {
        throw new ToolInputError(
          `pnpm build:publish failed. Fix the build, commit, push, and publish again.\n${logTail(build)}`,
          { reason: "artifact_build_failed" },
        );
      }
      // Files are read by path, so a link could point outside the build.
      const links = await run(
        cwd,
        "find",
        ["dist", "-type", "l"],
        GIT_TIMEOUT_MS,
      );
      if (links.exitCode !== 0 || links.stdout.trim()) {
        throw new ToolInputError(
          `The build output has symbolic links, which cannot publish:\n${links.stdout.trim()}`,
          { reason: "artifact_build_links" },
        );
      }
      const listed = await run(
        cwd,
        "find",
        ["dist", "-type", "f"],
        GIT_TIMEOUT_MS,
      );
      if (listed.exitCode !== 0) {
        throw new ToolInputError(
          `Could not list the build output in dist/. Publish again.\n${logTail(listed)}`,
          { reason: "artifact_build_unreadable" },
        );
      }
      const paths = listed.stdout
        .split("\n")
        .filter(Boolean)
        .map((listedPath) => path.posix.relative("dist", listedPath));
      const files = await mapBounded(
        paths,
        async (filePath): Promise<BuiltFile> => {
          const body = await workspace.readFileToBuffer({
            path: path.posix.join(cwd, "dist", filePath),
          });
          if (!body) {
            throw new ToolInputError(
              `dist/${filePath} disappeared while publishing. Publish again.`,
              { reason: "artifact_build_unreadable" },
            );
          }
          return { body, path: filePath };
        },
      );
      // The published version only moves forward through the branch's
      // history, so a slow publish cannot undo a newer one.
      const published = await readPublishedCommit(args.app.sql, slug);
      if (published && published !== commitSha) {
        const ancestor = await run(
          cwd,
          "git",
          ["merge-base", "--is-ancestor", published, commitSha],
          GIT_TIMEOUT_MS,
        );
        if (ancestor.exitCode !== 0) throw stalePublish(branch);
      }
      const manifest = await uploadArtifactFiles({
        files,
        slug,
        storage: args.storage,
      });
      const updated = await publishArtifactVersion(args.app.sql, {
        commitSha,
        expectedCommitSha: published,
        manifest,
        slug,
      });
      if (!updated) throw stalePublish(branch);
      const index = files.find((file) => file.path === "index.html");
      const objectCards = await annotateArtifact(args, {
        action: published ? "changed" : "created",
        slug,
        title: pageTitle(index?.body) ?? slug,
      });
      return {
        commit_sha: commitSha,
        files: files.length,
        objectCards,
        slug,
        url: artifactUrl(args.domain, slug),
      };
    },
  });
}
