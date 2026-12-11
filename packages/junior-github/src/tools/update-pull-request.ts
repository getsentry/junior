import { githubAnnotatedObject } from "../annotations.js";
import {
  type Actor,
  type PluginCodeChanges,
  type PluginWorkOwner,
  type PluginLogger,
  type PluginDecider,
  type PluginEgress,
  type PluginState,
  definePluginTool,
  PluginToolInputError,
  pluginToolOutputSchema,
  type PluginToolOutput,
  type SubscribableResource,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { subscribableResourceSchema } from "@sentry/junior-plugin-api";
import { gitHubPullRequestSubscribable } from "../events/pull-request.js";
import {
  appendGitHubRequesterAttribution,
  readGitHubBody,
  requesterPerson,
  resolveGitHubRequester,
} from "../tool-support/attribution.js";
import type { GitHubDb } from "../db/database.js";
import {
  CONVERT_PULL_REQUEST_TO_DRAFT,
  MARK_PULL_REQUEST_READY_FOR_REVIEW,
} from "../graphql-documents.js";
import { syncGitHubPullRequestRequesters } from "../pull-request-requesters/code-index.js";
import { recordGitHubPullRequestRequester } from "../pull-request-requesters/store.js";
import { setGitHubDraftChoice } from "../pull-request-requesters/draft-choices.js";
import { appendGitHubFooter } from "../conversation-footer.js";
import { pullRequestCall } from "../tool-support/guardian-call.js";
import {
  githubApi,
  githubErrorMessage,
  parseRepo,
  repoPath,
} from "../tool-support/github-api.js";
import {
  checkPullRequestDescription,
  PULL_REQUEST_BODY_RULES,
} from "../tool-support/pull-request-description.js";

const inputSchema = z
  .object({
    repo: z.string().describe('Repository in "owner/name" format.'),
    pull_request: z.number().int().positive().describe("Pull request number."),
    title: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Replacement pull request title."),
    body: z
      .string()
      .optional()
      .describe(`Replacement pull request body. ${PULL_REQUEST_BODY_RULES}`),
    base: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Replacement base branch."),
    state: z
      .enum(["open", "closed"])
      .optional()
      .describe("Replacement pull request state."),
    draft: z
      .boolean()
      .optional()
      .describe(
        "Set false to mark a draft pull request ready for review, or true to convert it back to a draft.",
      ),
    when_checks_pass: z
      .enum(["keep_draft", "mark_ready", "default"])
      .optional()
      .describe(
        "Draft only, when the requester chooses: what happens once required checks pass. mark_ready: mark it ready, even when CODEOWNERS or AGENTS.md would hold it. keep_draft: keep it a draft, even after they approve. default: drop the choice.",
      ),
  })
  .strict()
  .refine(
    ({ title, body, base, state, draft, when_checks_pass }) =>
      title !== undefined ||
      body !== undefined ||
      base !== undefined ||
      state !== undefined ||
      draft !== undefined ||
      when_checks_pass !== undefined,
    { message: "At least one pull request field must be provided." },
  );

const draftMutationResponseSchema = z.object({
  data: z.object({
    result: z.object({ pullRequest: z.object({ isDraft: z.boolean() }) }),
  }),
});
const pullRequestSchema = z.object({
  base: z.string(),
  body: z.string().nullable(),
  draft: z.boolean(),
  number: z.number(),
  state: z.string(),
  subscribable: subscribableResourceSchema.optional(),
  title: z.string(),
  url: z.string(),
});
type PullRequest = z.output<typeof pullRequestSchema>;
interface Result extends PluginToolOutput, PullRequest {
  target: "updatePullRequest";
  subscribable?: SubscribableResource | undefined;
}
const outputSchema = pluginToolOutputSchema.merge(
  pullRequestSchema.extend({
    target: z.literal("updatePullRequest"),
  }),
);

function nonEmptyString(value: string | undefined, name: string): string {
  if (!value?.trim()) {
    throw new PluginToolInputError(
      `${name} is missing in this Turn, so the GitHub footer cannot be added. No change to the call can fix this.`,
    );
  }
  return value.trim();
}

/** Change draft state through GitHub GraphQL and return the confirmed value. */
async function setPullRequestDraft(input: {
  draft: boolean;
  egress: PluginEgress;
  nodeId: string;
  repo: string;
}): Promise<boolean> {
  const mutation = input.draft
    ? CONVERT_PULL_REQUEST_TO_DRAFT
    : MARK_PULL_REQUEST_READY_FOR_REVIEW;
  const response = await githubApi(input.egress, {
    operation: `github.pull.draft.update:${input.repo.toLowerCase()}`,
    method: "POST",
    path: "/graphql",
    body: {
      ...mutation,
      variables: { id: input.nodeId },
    },
  });
  const payload = response.body;
  const isDraft =
    draftMutationResponseSchema.safeParse(payload).data?.data.result.pullRequest
      .isDraft;
  if (!response.ok || isDraft !== input.draft) {
    throw new Error(
      `GitHub pull request draft update failed with HTTP ${response.status}: ${githubErrorMessage(payload)}`,
    );
  }
  return isDraft;
}

/** Update mutable PR metadata while preserving runtime-owned body attribution. */
export function createGitHubUpdatePullRequestTool(
  /** Set when the description check experiment is on. */
  descriptionChecks = false,
) {
  return definePluginTool({
    annotations: {
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description:
      "Update an existing GitHub pull request's title, body, base branch, open/closed state, or draft state. Use this instead of raw GitHub API calls when changing PR metadata or marking a PR ready for review.",
    // Any update of Junior's own PR is upkeep. Only a merge, which this tool
    // cannot do, needs a person (`design/github.md`).
    guardian: (input, ctx) =>
      pullRequestCall(input, ctx, [
        "title",
        "body",
        "base",
        "state",
        "draft",
        "when_checks_pass",
      ]),
    inputSchema,
    outputSchema,
    async execute(
      input,
      _options,
      ctx: {
        actor?: Actor | undefined;
        codeChanges: Pick<PluginCodeChanges, "associateRequesters" | "list">;
        conversationId?: string | undefined;
        db: unknown;
        decider: PluginDecider;
        egress: PluginEgress;
        log: PluginLogger;
        events: { canSubscribe: boolean };
        conversationLink?: { url: string };
        resolveWorkOwner(): Promise<PluginWorkOwner | undefined>;
        state: PluginState;
      },
    ): Promise<Result> {
      const parsedInput = inputSchema.safeParse(input);
      if (!parsedInput.success) {
        throw new PluginToolInputError(
          "Invalid GitHub updatePullRequest input. Check the arguments against the tool schema and call it again.",
          { cause: parsedInput.error },
        );
      }
      const update = parsedInput.data;
      if (descriptionChecks && update.body !== undefined) {
        await checkPullRequestDescription(ctx.decider, update.body);
      }
      const repo = parseRepo(update.repo);
      const requester = await resolveGitHubRequester(ctx);
      const currentBody =
        update.body !== undefined
          ? await readGitHubBody(ctx.egress, {
              operation: "github.pull.get",
              path: `${repoPath(repo)}/pulls/${update.pull_request}`,
            })
          : undefined;
      const payload = {
        ...(update.title !== undefined ? { title: update.title } : undefined),
        ...(update.body !== undefined
          ? {
              body: appendGitHubFooter(
                appendGitHubRequesterAttribution(
                  update.body,
                  requester,
                  currentBody,
                ),
                nonEmptyString(ctx.conversationId, "conversationId"),
                ctx.conversationLink?.url,
              ),
            }
          : undefined),
        ...(update.base !== undefined ? { base: update.base } : undefined),
        ...(update.state !== undefined ? { state: update.state } : undefined),
      };
      const hasRestUpdate = Object.keys(payload).length > 0;
      const response = await githubApi(ctx.egress, {
        operation: hasRestUpdate ? "github.pull.update" : "github.pull.get",
        path: `${repoPath(repo)}/pulls/${update.pull_request}`,
        ...(hasRestUpdate ? { method: "PATCH", body: payload } : undefined),
      });
      const parsed = response.body;
      if (!response.ok) {
        const message = `GitHub pull request update failed with HTTP ${response.status}: ${githubErrorMessage(parsed)}`;
        // 404 and 422 mean the model named a missing pull request or GitHub
        // rejected the requested change, such as a base change in a stack.
        if (response.status === 404 || response.status === 422) {
          throw new PluginToolInputError(
            `${message}. Check repo and pull_request, and fix any field that GitHub names.`,
          );
        }
        throw new Error(message);
      }
      const providerResult = z
        .object({
          base: z.object({ ref: z.string() }),
          body: z.string().nullable().optional().default(null),
          draft: z.boolean(),
          html_url: z.string(),
          id: z.number().optional(),
          merged: z.boolean(),
          node_id: z.string().optional(),
          number: z.number(),
          state: z.string(),
          title: z.string(),
        })
        .parse(parsed);
      if (update.draft !== undefined && update.draft !== providerResult.draft) {
        if (!providerResult.node_id) {
          throw new Error(
            "GitHub pull request response did not include node_id.",
          );
        }
        providerResult.draft = await setPullRequestDraft({
          draft: update.draft,
          egress: ctx.egress,
          nodeId: providerResult.node_id,
          repo: repo.ref,
        });
      }
      // Marking it ready drops the requester's choice for the draft.
      if (update.when_checks_pass !== undefined || update.draft === false) {
        const choice = update.when_checks_pass;
        if (choice && choice !== "default" && !providerResult.draft) {
          throw new PluginToolInputError(
            "when_checks_pass needs a draft pull request. Set draft true too, or omit when_checks_pass.",
          );
        }
        await setGitHubDraftChoice(
          ctx.state,
          { number: providerResult.number, repositoryFullName: repo.ref },
          providerResult.draft && choice !== "default" ? choice : undefined,
        );
      }
      // Like attribution, each person who asks Junior to change the pull
      // request becomes one of its requesters.
      const identity = requesterPerson(requester)?.identity;
      if (identity) {
        const db = ctx.db as GitHubDb;
        await recordGitHubPullRequestRequester(db, {
          identityId: identity.id,
          number: providerResult.number,
          repositoryFullName: repo.ref,
        });
        await syncGitHubPullRequestRequesters({
          codeChanges: ctx.codeChanges,
          db,
          numbers: [providerResult.number],
          repositoryFullName: repo.ref,
        });
      }
      const subscribable = gitHubPullRequestSubscribable({
        canSubscribe: ctx.events.canSubscribe,
        number: providerResult.number,
        repo: repo.ref,
      });
      const data: PullRequest = {
        base: providerResult.base.ref,
        body: providerResult.body,
        draft: providerResult.draft,
        number: providerResult.number,
        state: providerResult.state,
        ...(subscribable ? { subscribable } : undefined),
        title: providerResult.title,
        url: providerResult.html_url,
      };
      return {
        objectAnnotations: [
          {
            action: "changed",
            ...githubAnnotatedObject({
              repo: repo.ref,
              number: providerResult.number,
              id:
                providerResult.id === undefined
                  ? undefined
                  : String(providerResult.id),
              title: providerResult.title,
              url: providerResult.html_url,
              objectType: "code_change",
            }),
          },
        ],
        target: "updatePullRequest",
        ...data,
      };
    },
  });
}
