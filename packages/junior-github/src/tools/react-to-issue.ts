import {
  type PluginEgress,
  type PluginToolOutput,
  definePluginTool,
  PluginToolInputError,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { repositoryCall } from "../tool-support/guardian-call.js";
import * as z from "zod";
import {
  githubApi,
  githubErrorMessage,
  parseRepo,
  repoPath,
} from "../tool-support/github-api.js";

// GitHub's REST reaction contents.
const REACTION_CONTENTS = [
  "+1",
  "-1",
  "laugh",
  "confused",
  "heart",
  "hooray",
  "rocket",
  "eyes",
] as const;

const inputSchema = z
  .object({
    repo: z.string().describe('Repository in "owner/name" format.'),
    issue: z
      .number()
      .int()
      .positive()
      .describe("Issue or pull request number."),
    content: z.enum(REACTION_CONTENTS).describe("Reaction to add."),
  })
  .strict();

const outputSchema = pluginToolOutputSchema.extend({
  target: z.literal("reactToIssue"),
  repo: z.string(),
  number: z.number(),
  content: z.enum(REACTION_CONTENTS),
  reaction_id: z.number(),
});
interface Result extends PluginToolOutput {
  target: "reactToIssue";
  repo: string;
  number: number;
  content: (typeof REACTION_CONTENTS)[number];
  reaction_id: number;
}

/** Add the App bot's reaction to an issue or pull request itself. */
export const gitHubReactToIssueTool = definePluginTool({
  annotations: {
    destructiveHint: false,
    // GitHub returns the existing reaction when the bot already added it.
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: false,
  },
  description:
    "React with an emoji to a GitHub issue or pull request itself, for example to show that you started work on it. Reacting again with the same content changes nothing.",
  inputSchema,
  guardian: (input, ctx) => repositoryCall(input.repo, ctx, input.issue),
  outputSchema,
  async execute(
    input,
    _options,
    { egress }: { egress: PluginEgress },
  ): Promise<Result> {
    const repo = parseRepo(input.repo);
    const response = await githubApi(egress, {
      operation: "github.issue.reaction.create",
      method: "POST",
      path: `${repoPath(repo)}/issues/${input.issue}/reactions`,
      body: { content: input.content },
    });
    if (!response.ok) {
      const message = `GitHub issue reaction failed with HTTP ${response.status}: ${githubErrorMessage(response.body)}`;
      if (response.status === 404 || response.status === 422) {
        throw new PluginToolInputError(
          `${message}. Check repo and issue, and fix any field that GitHub names.`,
        );
      }
      throw new Error(message);
    }
    const reaction = z.object({ id: z.number() }).parse(response.body);
    return {
      target: "reactToIssue",
      repo: repo.ref,
      number: input.issue,
      content: input.content,
      reaction_id: reaction.id,
    };
  },
});
