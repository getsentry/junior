/**
 * Publish an artifact's checkout: merge in the latest default branch and
 * commits pushed by others, run the publish checks, push the artifact's
 * branch, build it, and serve that build at the artifact's URL. The
 * publishArtifact tool and the dev preview's Publish button share it.
 */
import path from "node:path";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { SandboxCommandInput } from "@/chat/sandbox/workspace";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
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
} from "./checkout";
import { clearArtifactDraft } from "./publish-store";
import { publishArtifactVersion, readPublishedCommit } from "./store";
import {
  annotateArtifact,
  artifactBranch,
  artifactDirectory,
  GIT_TIMEOUT_MS,
  pageTitle,
  type ArtifactToolArgs,
} from "./tool-support";
import { uploadArtifactFiles, type BuiltFile } from "./upload";

/** The artifact tools' args, with the storage that keeps built files. */
export type ArtifactPublishArgs = ArtifactToolArgs & {
  storage: Pick<AttachmentStorage, "put">;
};

function stalePublish(branch: string) {
  return new ToolInputError(
    `A newer commit of ${branch} was published meanwhile. Publish again to merge it in.`,
    { reason: "artifact_publish_stale" },
  );
}

/**
 * Publish the artifact from the checkout at `cwd`, which must be a checkout
 * of the artifacts repository. `message` names the uncommitted changes.
 * With `applyDraft`, the unpublished draft on origin is applied first.
 * Throws a ToolInputError when a step fails.
 */
export async function publishArtifactCheckout(
  args: ArtifactPublishArgs,
  input: { applyDraft?: boolean; cwd: string; message: string; slug: string },
): Promise<{
  commitSha: string;
  files: number;
  objectCards: Awaited<ReturnType<typeof annotateArtifact>>;
  published: string | null;
}> {
  const { workspace } = args;
  const { cwd, message, slug } = input;
  const run = (
    dir: string,
    cmd: string,
    cmdArgs: string[],
    timeoutMs: number,
  ) => workspace.runCommand({ args: cmdArgs, cmd, cwd: dir, timeoutMs });
  const runScript = (command: SandboxCommandInput) =>
    workspace.runCommand(command);
  const branch = artifactBranch(slug);
  if ((await currentBranch(args, cwd)) === branch) {
    await commitChanges(args, cwd, message);
  }
  await updateArtifactBranch(args, cwd, slug, {
    applyDraft: input.applyDraft,
  });
  const directory = artifactDirectory(slug);
  const layout = await run(cwd, "test", ["-d", directory], GIT_TIMEOUT_MS);
  if (layout.exitCode !== 0) {
    throw new ToolInputError(
      `${branch} has no ${directory}. Scaffold it with \`pnpm new\`, then publish again.`,
      { reason: "artifact_checkout_wrong_branch" },
    );
  }
  await installDependencies(args, cwd);
  // An applied draft is uncommitted. Its commit hook needs the dependencies.
  await commitChanges(args, cwd, message);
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
  if (head.exitCode !== 0 || remote.stdout.split(/\s/, 1)[0] !== commitSha) {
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
  const links = await run(cwd, "find", ["dist", "-type", "l"], GIT_TIMEOUT_MS);
  if (links.exitCode !== 0 || links.stdout.trim()) {
    throw new ToolInputError(
      `The build output has symbolic links, which cannot publish:\n${links.stdout.trim()}`,
      { reason: "artifact_build_links" },
    );
  }
  const listed = await run(cwd, "find", ["dist", "-type", "f"], GIT_TIMEOUT_MS);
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
  const draft = await deleteArtifactDraft(args, cwd, slug);
  if (draft) await clearArtifactDraft(args.app.sql, slug, draft);
  const index = files.find((file) => file.path === "index.html");
  const objectCards = await annotateArtifact(args, {
    action: published ? "changed" : "created",
    slug,
    // The page title names the artifact on its card, else the slug does.
    title: pageTitle(index?.body) ?? slug,
  });
  return { commitSha, files: files.length, objectCards, published };
}
