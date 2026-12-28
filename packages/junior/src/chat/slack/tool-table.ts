import type { AppContext } from "@/app/context-types";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { userLookupIdentityProviders } from "@/chat/identities/lookup-providers";
import { readSandboxFileUpload } from "@/chat/sandbox/file-uploads";
import { resolveChannelCapabilities } from "@/chat/slack-format/channel-capabilities";
import { toolAttachmentStore } from "@/chat/tool-runtime/attachments";
import type { SlackToolContext } from "@/chat/tool-runtime/slack-context";
import {
  forTurnsThat,
  runBuiltTool,
  staticTool,
  toolTable,
  withDisabledReason,
  type StaticTool,
  type StaticToolRules,
  type ToolBuilder,
  type ToolRun,
} from "@/chat/tool-tables/table";
import type { StaticZodToolDefinition } from "@/chat/tool-support/zod-tool";
import { createAddReactionTool } from "@/chat/tools/add-reaction";
import {
  createUserLookupTool,
  userLookupToolDefinition,
} from "@/chat/tools/user-lookup";
import { readCodeChannelOrigin } from "./code-channel/open";
import { slackReactionRenderer } from "./reactions";
import { createSlackCanvasCreateTool } from "./tools/canvas/create";
import {
  createSlackCanvasEditTool,
  slackCanvasEditToolDefinition,
} from "./tools/canvas/edit";
import {
  createSlackCanvasReadTool,
  slackCanvasReadToolDefinition,
} from "./tools/canvas/read";
import {
  createSlackCanvasWriteTool,
  slackCanvasWriteToolDefinition,
} from "./tools/canvas/write";
import {
  createSlackChannelJoinTool,
  slackChannelJoinToolDefinition,
} from "./tools/channel-join";
import {
  createSlackChannelListMessagesTool,
  slackChannelListMessagesToolDefinition,
} from "./tools/channel-list-messages";
import {
  closeCodeChannelToolDefinition,
  createCloseCodeChannelTool,
} from "./tools/close-code-channel";
import {
  createSlackListAddItemsTool,
  slackListAddItemsToolDefinition,
} from "./tools/list/add-items";
import {
  createSlackListCreateTool,
  slackListCreateToolDefinition,
} from "./tools/list/create";
import {
  createSlackListGetItemsTool,
  slackListGetItemsToolDefinition,
} from "./tools/list/get-items";
import {
  createSlackListUpdateItemTool,
  slackListUpdateItemToolDefinition,
} from "./tools/list/update-item";
import {
  createOpenCodeChannelTool,
  openCodeChannelToolDefinition,
} from "./tools/open-code-channel";
import {
  createSlackPublicSearchTool,
  slackPublicSearchToolDefinition,
} from "./tools/public-search";
import { createSlackSendFilesTool } from "./tools/send-files";
import {
  createSlackThreadMessageSearchTool,
  searchThreadMessagesToolDefinition,
} from "./tools/thread-message-search";
import {
  createSlackThreadReadTool,
  slackThreadReadToolDefinition,
} from "./tools/thread-read";

const SLACK_ONLY = {
  when: ({ platform }) => platform === "slack",
} satisfies StaticToolRules;

function slackTool(
  definition: StaticZodToolDefinition,
  build: ToolBuilder<AppContext>,
): StaticTool<AppContext> {
  return staticTool(definition, build, SLACK_ONLY);
}

function codeChannelRules(reason: string): StaticToolRules {
  const { disabledReason, when } = forTurnsThat(
    ({ postsToLocation }) => postsToLocation,
    reason,
  );
  return {
    disabledReason,
    when: (scope) =>
      SLACK_ONLY.when(scope) &&
      when(scope) &&
      isExperimentalFeatureEnabled(scope.app, "code-channels"),
  };
}

function withSlack(
  build: (
    slack: SlackToolContext,
    run: ToolRun<AppContext>,
  ) => ReturnType<ToolBuilder>,
): ToolBuilder<AppContext> {
  return (run) => {
    if (!run.slack) throw new Error("Slack tool bound without a Slack context");
    return build(run.slack, run);
  };
}

function isPublic({ context }: ToolRun<AppContext>): boolean {
  return context.threadPrivacy === "public";
}

export const slackTools = toolTable<AppContext>({
  slackCanvasRead: slackTool(slackCanvasReadToolDefinition, ({ context }) =>
    createSlackCanvasReadTool(context.app),
  ),
  slackCanvasEdit: slackTool(
    slackCanvasEditToolDefinition,
    ({ context, options }) =>
      createSlackCanvasEditTool(context.app, options.toolState),
  ),
  slackCanvasWrite: slackTool(
    slackCanvasWriteToolDefinition,
    ({ context, options }) =>
      createSlackCanvasWriteTool(context.app, options.toolState),
  ),
  slackThreadRead: staticTool(
    slackThreadReadToolDefinition,
    ({ context: { app, threadId }, slack }) =>
      createSlackThreadReadTool(app, slack, { threadId, db: app.sql }),
    {
      when: ({ app, platform }) =>
        platform === "slack" || Boolean(app.config.slack.botToken),
    },
  ),
  slackChannelJoin: slackTool(
    slackChannelJoinToolDefinition,
    withSlack((slack, { context }) =>
      createSlackChannelJoinTool(context.app, slack),
    ),
  ),
  openCodeChannel: staticTool(
    openCodeChannelToolDefinition,
    (run) => {
      const { app, messageAgent, source, threadId, turnId } = run.context;
      const origin = readCodeChannelOrigin(source);
      return origin && messageAgent && turnId && isPublic(run)
        ? createOpenCodeChannelTool(app, {
            threadId,
            messageAgent,
            origin,
            turnId,
          })
        : undefined;
    },
    codeChannelRules(
      "Only a Turn that posts to its Location can open a code channel.",
    ),
  ),
  closeCodeChannel: staticTool(
    closeCodeChannelToolDefinition,
    (run) =>
      isPublic(run)
        ? createCloseCodeChannelTool(run.context.app, {
            threadId: run.context.threadId,
          })
        : undefined,
    codeChannelRules(
      "Only a Turn that posts to its Location can close a code channel.",
    ),
  ),
  searchConversationMessages: slackTool(
    searchThreadMessagesToolDefinition,
    withSlack((slack, run) =>
      isPublic(run)
        ? createSlackThreadMessageSearchTool(
            run.context.app,
            slack.teamId,
            run.context.threadId,
          )
        : undefined,
    ),
  ),
  slackPublicSearch: slackTool(slackPublicSearchToolDefinition, ({ context }) =>
    withDisabledReason(
      createSlackPublicSearchTool(context.app, context.slackActionToken),
      context.slackActionToken
        ? undefined
        : "Slack gives a search token only for a new message or mention.",
    ),
  ),
  userLookup: {
    ...SLACK_ONLY,
    definition: ({ app }) =>
      userLookupToolDefinition(userLookupIdentityProviders(app)),
    build: withSlack(({ teamId }, { context: { app, egress } }) =>
      createUserLookupTool(
        app,
        teamId,
        userLookupIdentityProviders(app),
        egress,
      ),
    ),
  },
  slackListCreate: slackTool(
    slackListCreateToolDefinition,
    ({ context, options }) =>
      createSlackListCreateTool(context.app, options.toolState),
  ),
  slackListAddItems: slackTool(
    slackListAddItemsToolDefinition,
    ({ context, options }) =>
      createSlackListAddItemsTool(context.app, options.toolState),
  ),
  slackListGetItems: slackTool(slackListGetItemsToolDefinition, ({ context }) =>
    createSlackListGetItemsTool(context.app),
  ),
  slackListUpdateItem: slackTool(
    slackListUpdateItemToolDefinition,
    ({ context, options }) =>
      createSlackListUpdateItemTool(context.app, options.toolState),
  ),
  slackCanvasCreate: runBuiltTool(({ context, options, slack }) => {
    const post = slack?.post;
    return post &&
      resolveChannelCapabilities(post.destinationChannelId).canCreateCanvas
      ? withDisabledReason(
          createSlackCanvasCreateTool(context.app, post, options.toolState),
          post.answersInThread
            ? "This Turn answers in its Thread and posts nothing to Slack."
            : undefined,
        )
      : undefined;
  }),
  sendFiles: runBuiltTool(({ context, options, slack }) => {
    const post = slack?.post;
    return post &&
      resolveChannelCapabilities(post.locationChannelId).canSendFiles
      ? createSlackSendFilesTool(
          context.app,
          post,
          options.toolState,
          (input) => readSandboxFileUpload(context.workspace, input),
          context.threadId,
          toolAttachmentStore(context),
        )
      : undefined;
  }),
  slackChannelListMessages: slackTool(
    slackChannelListMessagesToolDefinition,
    withSlack((slack, { context }) =>
      createSlackChannelListMessagesTool(context.app, slack),
    ),
  ),
  addReaction: runBuiltTool(({ context, slack }) => {
    const { app, requesterMessageId, threadId } = context;
    const target = requesterMessageId
      ? { threadId, messageId: requesterMessageId }
      : undefined;
    const post = slack?.post;
    const renderer =
      post?.messageChannelId &&
      post.messageTs &&
      !post.answersInThread &&
      resolveChannelCapabilities(post.locationChannelId).canAddReactions
        ? slackReactionRenderer(app, {
            channelId: post.messageChannelId,
            threadId,
            messageTs: post.messageTs,
          })
        : undefined;
    return withDisabledReason(
      createAddReactionTool(app, target, renderer),
      target || renderer
        ? undefined
        : "It needs a person's message in this Turn to react to.",
    );
  }),
});
