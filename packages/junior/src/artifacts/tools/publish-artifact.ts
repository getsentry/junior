import path from "node:path";
import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { normalizeSandboxPath } from "@/chat/sandbox/file-uploads";
import type { SandboxCommandInput } from "@/chat/sandbox/workspace";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { mapBounded } from "@/fan-out";
import {
  commitChanges,
  currentBranch,
  deleteArtifactDraft,
  installDependencies,
  LONG_COMMAND_TIMEOUT_MS,
  logTail,
  pushArtifactBranch,
  runArtifactStep,
  updateArtifactBranch,
} from "../checkout";
import { publishArtifactVersion, readPublishedCommit } from "../store";
import {
  ARTIFACTS_TOOL_SOURCE,
  annotateArtifact,
  artifactBranch,
  artifactDirectory,
  artifactUrl,
  GIT_TIMEOUT_MS,
  pageTitle,
  requireArtifact,
  requireArtifactCheckout,
  type ArtifactToolArgs,
} from "../tool-support";
import { uploadArtifactFiles, type BuiltFile } from "../upload";

const outputSchema = juniorToolOutputSchema.extend({
  commit_sha: z.string().min(1),
  files: z.number().int().positive(),
  objectCards: z.array(ownedObjectAnnotationSchema),
  slug: z.string().min(1),
  url: z.string().url(),
});

function stalePublish(branch: string) {
  return new ToolInputError(
    `A newer commit of ${branch} was published meanwhile. Publish again to merge it in.`,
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
  const runScript = (input: SandboxCommandInput) => workspace.runCommand(input);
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
      const branch = artifactBranch(slug);
      await requireArtifactCheckout(args, cwd);
      if ((await currentBranch(args, cwd)) === branch) {
        await commitChanges(args, cwd, message);
      }
      await updateArtifactBranch(args, cwd, slug);
      const directory = artifactDirectory(slug);
      const layout = await run(cwd, "test", ["-d", directory], GIT_TIMEOUT_MS);
      if (layout.exitCode !== 0) {
        throw new ToolInputError(
          `${branch} has no ${directory}. Scaffold it with \`pnpm new\`, then publish again.`,
          { reason: "artifact_checkout_wrong_branch" },
        );
      }
      await installDependencies(args, cwd);
      const checked = await runArtifactStep(runScript, "check", {
        args: ["check:publish"],
        cmd: "pnpm",
        cwd,
        timeoutMs: LONG_COMMAND_TIMEOUT_MS,
      });
      if (checked.exitCode !== 0) {
        throw new ToolInputError(
          `pnpm check:publish failed. Fix what it reports, then publish again.\n${logTail(checked)}`,
          { reason: "artifact_checks_failed" },
        );
      }
      await pushArtifactBranch(args, cwd, slug);
      const head = await run(cwd, "git", ["rev-parse", "HEAD"], GIT_TIMEOUT_MS);
      const commitSha = head.stdout.trim();
      // The published version must match a commit that git keeps.
      const remote = await run(
        cwd,
        "git",
        ["ls-remote", "origin", `refs/heads/${branch}`],
        GIT_TIMEOUT_MS,
      );
      if (
        head.exitCode !== 0 ||
        remote.stdout.split(/\s/, 1)[0] !== commitSha
      ) {
        throw new ToolInputError(
          `${branch} on origin is not at HEAD (${commitSha}) after the push. Publish again.`,
          { reason: "artifact_not_pushed" },
        );
      }
      // The newest change names the version, not a merge of the framework.
      const subject = await run(
        cwd,
        "git",
        ["log", "-1", "--no-merges", "--format=%s", "HEAD"],
        GIT_TIMEOUT_MS,
      );

      const build = await runArtifactStep(runScript, "build", {
        args: ["build:publish"],
        cmd: "pnpm",
        cwd,
        timeoutMs: LONG_COMMAND_TIMEOUT_MS,
      });
      if (build.exitCode !== 0) {
        throw new ToolInputError(
          `pnpm build:publish failed. Fix the build, then publish again.\n${logTail(build)}`,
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
        message: (subject.exitCode === 0 && subject.stdout.trim()) || null,
        slug,
      });
      if (!updated) throw stalePublish(branch);
      await deleteArtifactDraft(args, cwd, slug);
      const index = files.find((file) => file.path === "index.html");
      const objectCards = await annotateArtifact(args, {
        action: published ? "changed" : "created",
        slug,
        // The page title names the artifact on its card, else the slug does.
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
