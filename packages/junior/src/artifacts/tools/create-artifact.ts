import { ownedObjectAnnotationSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { normalizeSandboxPath } from "@/chat/sandbox/file-uploads";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { zodTool } from "@/chat/tool-support/zod-tool";
import {
  createArtifactBranch,
  hasUncommittedChanges,
  installDependencies,
  LONG_COMMAND_TIMEOUT_MS,
  logTail,
  runArtifactStep,
} from "../checkout";
import { openPreview, type PreviewToolArgs } from "../open-preview";
import { artifactSlugStem, reserveArtifact } from "../store";
import {
  ARTIFACTS_TOOL_SOURCE,
  artifactBranch,
  artifactDirectory,
  artifactUrl,
  requireArtifactCheckout,
} from "../tool-support";

const outputSchema = juniorToolOutputSchema.extend({
  branch: z.string().min(1),
  directory: z.string().min(1),
  objectCards: z.array(ownedObjectAnnotationSchema),
  preview_url: z.string().url(),
  slug: z.string().min(1),
  url: z.string().url(),
});

/**
 * Create a tool that reserves a new artifact for the person who runs the
 * Turn, who becomes its owner, scaffolds it on its own branch of a checkout,
 * and opens its dev preview.
 *
 * @runBuilt createArtifact
 */
export function createCreateArtifactTool(args: PreviewToolArgs) {
  const { workspace } = args;
  return zodTool({
    exposure: "deferred",
    source: ARTIFACTS_TOOL_SOURCE,
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      readOnlyHint: false,
    },
    approvalMode: "review",
    description:
      "Reserve a new artifact owned by the person who asked, make its branch from the latest default branch in a checkout of the artifacts repository, scaffold it there, install dependencies, and serve its dev preview to the people who can read this conversation. Returns the slug, branch, source directory, dev preview URL, and the URL where it serves once published. Only the owner can unpublish it.",
    // Everyone who can read this Conversation can open the preview.
    guardian: ({ name }) => ({
      target: { ref: `new artifact ${name} dev preview`, audience: "internal" },
    }),
    describeProposal: ({ name }) => `Create artifact ${name}.`,
    inputSchema: z
      .object({
        name: z
          .string()
          .min(1)
          .describe(
            "A few words that name the content, such as `ingest latency`. No names or dates. The slug is these words in kebab case plus a random suffix.",
          ),
        title: z
          .string()
          .min(1)
          .describe("The page title, which also names the artifact's card."),
        description: z
          .string()
          .min(1)
          .describe("One sentence on what the artifact shows."),
        path: z
          .string()
          .min(1)
          .describe(
            "Sandbox path of a checkout of the artifacts repository, without uncommitted changes. It ends on the new artifact's branch.",
          ),
      })
      .strict(),
    outputSchema,
    async execute({ description, name, path: checkoutPath, title }) {
      const stem = artifactSlugStem(name);
      if (!stem) {
        throw new ToolInputError(
          "The name has no letters or digits. Name the content in a few words.",
          { reason: "artifact_name_invalid" },
        );
      }
      const owner = await args.resolveUser();
      if (!owner) {
        throw new ToolInputError(
          "An artifact needs an owner, and no person runs this Turn. A person must ask for the artifact.",
          { reason: "artifact_owner_missing" },
        );
      }
      const cwd = normalizeSandboxPath(checkoutPath);
      await requireArtifactCheckout(args, cwd);
      if (await hasUncommittedChanges(args, cwd)) {
        throw new ToolInputError(
          `${cwd} has uncommitted changes. Commit or stash them, or use a fresh clone, then create the artifact.`,
          { reason: "artifact_checkout_dirty" },
        );
      }
      const slug = await reserveArtifact(args.app.sql, {
        ownerUserId: owner.id,
        stem,
      });
      if (!slug) {
        throw new ToolInputError(
          "Every slug tried for this name is taken. Try again, or use another name.",
          { reason: "artifact_slug_taken" },
        );
      }

      await createArtifactBranch(args, cwd, slug);
      await installDependencies(args, cwd);
      const scaffolded = await runArtifactStep(
        (input) => workspace.runCommand(input),
        "scaffold",
        {
          args: [
            "new",
            slug,
            "--title",
            title,
            "--description",
            description,
            "--owner",
            owner.name,
          ],
          cmd: "pnpm",
          cwd,
          timeoutMs: LONG_COMMAND_TIMEOUT_MS,
        },
      );
      if (scaffolded.exitCode !== 0) {
        throw new ToolInputError(
          `pnpm new failed for ${slug}. Fix what it reports, then run it in ${cwd} as \`pnpm new ${slug} --title ... --description ... --owner ...\`, and call openArtifactPreview.\n${logTail(scaffolded)}`,
          { reason: "artifact_scaffold_failed" },
        );
      }
      const preview = await openPreview(args, { cwd, slug });
      return {
        branch: artifactBranch(slug),
        directory: artifactDirectory(slug),
        objectCards: preview.objectCards,
        preview_url: preview.url,
        slug,
        url: artifactUrl(args.domain, slug),
      };
    },
  });
}
