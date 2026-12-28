import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { TurnStepsContext } from "@/chat/core-hooks/engine-app-context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import type { BotNames } from "@/chat/bot-name";
import { listReferenceFiles } from "@/chat/discovery";
import { isDeepStrictEqual } from "node:util";
import {
  renderSystemMessageUpdate,
  type SystemMessage,
} from "@earendil-works/pi-ai";
import type { Platform, SlackLocation } from "@sentry/junior-plugin-api";
import type { PromptMode, TurnInputSender } from "@/chat/system-prompt-rules";
import { renderCurrentInstruction } from "@/chat/current-instruction";
import { buildCapabilitySections, buildTurnContextPrompt } from "@/chat/prompt";
import { getPluginUserPromptContributions } from "@/chat/plugin-hooks/prompt";
import { buildDeploymentSystemPrompt } from "@/chat/system-prompt";
import { loadTurnThreadNotes } from "@/threads/notes";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { readUserCustomization } from "@/chat/identities/customization";
import type { PiMessage } from "@/core/model/pi-messages";
import { systemSectionsUpdate } from "@/chat/pi/agent-history";
import { renderAgentsInstructionsForPrompt } from "@/chat/sandbox/repository-instructions";
import type { RepositoryInstructions } from "@/chat/repository-instructions-types";
import {
  hasRuntimeTurnContext,
  retainRuntimeTurnContext,
  stripRuntimeTurnContext,
} from "@/chat/pi/transcript";
import { serializeGenAiAttribute, type LogContext } from "@/chat/logging";
import { toCanonicalInputMessage } from "@/chat/thread-privacy";
import type { ThreadPrivacy } from "@/records/thread-values";
import type { SkillMetadata } from "@/chat/skill-types";
import type { ActiveMcpCatalogSummary } from "@/chat/mcp/active-catalog";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { isUserActor, type Actor } from "@/chat/actor";
import { findActorTimezone } from "@/chat/identities/timezone";
import type { PluginTurnContext } from "@/chat/plugins/prompt";
import { renderTag } from "@sentry/junior-plugin-api";
import type { ThreadSpace } from "@/threads/sql/spaces";
import type { Workspace } from "@/chat/sandbox/workspaces/types";
import { isVisionImageMediaType } from "@/chat/attachments/media";
import type { AgentInstructionActor, AgentRun } from "@/chat/agent/types";
import type { AgentAttachment } from "@/chat/attachments/agent-attachment";

export type UserContentPart =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface PromptInput {
  contextContentParts: UserContentPart[];
  userContentParts: UserContentPart[];
}

export interface PromptAssembly {
  baseInstructions: string;
  platform: Platform;
  contextContentParts: UserContentPart[];
  inputMessages: Array<{
    role: string;
    content: Record<string, unknown>[];
  }>;
  inputMessagesAttribute: string | undefined;
  promptTimestamp?: number;
  promptHistoryMessages: PiMessage[];
  sectionsMessage?: SystemMessage;
  shouldPromptAgent: boolean;
  turnContexts: PluginTurnContext[];
  userContentParts: UserContentPart[];
}

export type PromptHookContext = Parameters<
  typeof getPluginUserPromptContributions
>[1]["context"];

export interface PromptTurnContext {
  threadNotes?: Awaited<ReturnType<typeof loadTurnThreadNotes>>;
  pluginUserPromptContributions: Awaited<
    ReturnType<typeof getPluginUserPromptContributions>
  >;
  userCustomization?: string | undefined;
  workspaces?: Workspace[];
  askerTimezone?: string | undefined;
}

interface PromptReplayArgs {
  existingTurnMessages: PiMessage[];
  promptSaved: boolean;
  resumedFromSessionRecord: boolean;
  userContentParts: UserContentPart[];
}

export function buildUserTurnText(
  userInput: string,
  actor?: AgentInstructionActor,
): string {
  return renderCurrentInstruction(userInput, actor);
}

export function instructionActorFor(
  actor: Actor,
  slackTs?: string,
): AgentInstructionActor | undefined {
  if (!isUserActor(actor)) return undefined;
  const authorName = actor.fullName ?? actor.userName;
  return {
    authorId: actor.userId,
    ...(authorName ? { authorName } : undefined),
    ...(slackTs ? { slackTs } : undefined),
  };
}

export function toObservablePromptPart(
  part: UserContentPart,
): Record<string, unknown> {
  if (part.type === "text") {
    return {
      type: "text",
      text: part.text,
    };
  }

  return {
    type: "image",
    mimeType: part.mimeType,
    data: `[omitted:${part.data.length}]`,
  };
}

function buildOmittedImageAttachmentNotice(count: number): string {
  return renderTag("omitted-image-attachments", {}, [
    `count: ${count}`,
    "Slack included image attachments with this turn, but this runtime cannot analyze images because no vision model is configured.",
    "Do not claim that no image was attached.",
    "If the user asks about image contents, explain that image analysis is unavailable in this runtime and continue with any text or non-image files that are still available.",
  ]);
}

export function attachmentContentParts(args: {
  omittedImageAttachmentCount: number;
  userAttachments?: readonly AgentAttachment[] | undefined;
}): UserContentPart[] {
  const userContentParts: UserContentPart[] = [];
  if (args.omittedImageAttachmentCount > 0) {
    const omittedImagesNotice = buildOmittedImageAttachmentNotice(
      args.omittedImageAttachmentCount,
    );
    userContentParts.push({ type: "text", text: omittedImagesNotice });
  }

  for (const attachment of args.userAttachments ?? []) {
    if (attachment.promptText) {
      userContentParts.push({
        type: "text",
        text: attachment.promptText,
      });
      continue;
    }

    if (attachment.attachmentId) {
      userContentParts.push({
        type: "text",
        text: `Stored attachment: ${JSON.stringify({ attachment_id: attachment.attachmentId, filename: attachment.filename, media_type: attachment.mediaType })}. Use loadAttachment to access the original file.`,
      });
    }

    if (isVisionImageMediaType(attachment.mediaType)) {
      if (!attachment.data) {
        throw new Error("Image attachment is missing image data");
      }
      userContentParts.push({
        type: "image",
        data: attachment.data.toString("base64"),
        mimeType: attachment.mediaType,
      });
      continue;
    }

    throw new Error("Non-image attachment is missing its prompt text");
  }

  return userContentParts;
}

function withoutTrailingUncheckpointedUserPrompt(
  messages: PiMessage[] | undefined,
  userContentParts: UserContentPart[],
): { messages: PiMessage[]; promptTimestamp?: number | undefined } {
  if (!messages || messages.length === 0) {
    return { messages: [] };
  }

  const lastMessage = messages.at(-1) as
    | { content?: unknown; role?: unknown }
    | undefined;
  if (lastMessage?.role !== "user") {
    return { messages };
  }
  const comparableLastMessage = stripRuntimeTurnContext([
    lastMessage as PiMessage,
  ])[0] as { content?: unknown } | undefined;
  if (
    !userPromptContentMatches(comparableLastMessage?.content, userContentParts)
  ) {
    return { messages };
  }
  const promptTimestamp =
    typeof (lastMessage as { timestamp?: unknown }).timestamp === "number"
      ? (lastMessage as { timestamp: number }).timestamp
      : undefined;
  const withoutPrompt = messages.slice(0, -1);
  const previousMessage = withoutPrompt.at(-1);
  if (
    previousMessage &&
    stripRuntimeTurnContext([previousMessage, lastMessage as PiMessage])
      .length === 1
  ) {
    return { messages: withoutPrompt.slice(0, -1), promptTimestamp };
  }
  return { messages: withoutPrompt, promptTimestamp };
}

function userPromptContentMatches(
  storedContent: unknown,
  currentContent: UserContentPart[],
): boolean {
  return isDeepStrictEqual(storedContent, currentContent);
}

function isUserContentPart(value: unknown): value is UserContentPart {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }
  if (value.type === "text") {
    return "text" in value && typeof value.text === "string";
  }
  return (
    value.type === "image" &&
    "data" in value &&
    typeof value.data === "string" &&
    "mimeType" in value &&
    typeof value.mimeType === "string"
  );
}

export async function loadUserCustomization(
  app: Pick<BaseContext, "config" | "sql">,
  context: Pick<PromptHookContext, "resolveActorIdentity">,
): Promise<string | undefined> {
  if (!isExperimentalFeatureEnabled(app, "user-customization"))
    return undefined;
  const user = (await context.resolveActorIdentity?.())?.user;
  return user ? await readUserCustomization(app, user.id) : undefined;
}

export async function loadAskerTimezone(
  app: Pick<BaseContext, "config" | "sql">,
  actor: Actor | undefined,
  context: Pick<PromptHookContext, "resolveActorIdentity">,
): Promise<string | undefined> {
  return await findActorTimezone({
    actor,
    db: app.sql.db(),
    nowMs: Date.now(),
    resolveUserId: async () =>
      (await context.resolveActorIdentity?.())?.user?.id,
  });
}

export function userCustomizationTurnContext(text: string): PluginTurnContext {
  return {
    pluginName: "junior",
    kind: "user_customization",
    version: 1,
    content: { text },
    loadedAtMs: Date.now(),
  };
}

function checkpointedPrompt(args: {
  turnMessages: PiMessage[];
  userContentParts: UserContentPart[];
}):
  | {
      contextContentParts: UserContentPart[];
      userContentParts: UserContentPart[];
    }
  | undefined {
  const { turnMessages } = args;
  const durableTurnMessages = stripRuntimeTurnContext(turnMessages);
  if (durableTurnMessages.length !== 1) {
    return undefined;
  }
  const message = durableTurnMessages[0] as
    | { content?: unknown; role?: unknown }
    | undefined;
  if (message?.role !== "user" || !Array.isArray(message.content)) {
    return undefined;
  }
  if (!userPromptContentMatches(message.content, args.userContentParts)) {
    return undefined;
  }
  if (!message.content.every(isUserContentPart)) {
    return undefined;
  }
  const contextContentParts = retainRuntimeTurnContext(turnMessages).flatMap(
    (runtimeMessage) => {
      const content = (runtimeMessage as { content?: unknown }).content;
      return Array.isArray(content) && content.every(isUserContentPart)
        ? content
        : [];
    },
  );
  return {
    contextContentParts,
    userContentParts: message.content,
  };
}

function planPromptReplay(args: PromptReplayArgs) {
  const hasPromptCheckpoint = args.resumedFromSessionRecord && args.promptSaved;
  const shouldPromptAgent =
    !args.resumedFromSessionRecord || !hasPromptCheckpoint;
  const replayedPrompt =
    shouldPromptAgent && !args.resumedFromSessionRecord
      ? checkpointedPrompt({
          turnMessages: args.existingTurnMessages,
          userContentParts: args.userContentParts,
        })
      : undefined;
  return {
    loadsTurnContext: shouldPromptAgent && !replayedPrompt,
    replayedPrompt,
    shouldPromptAgent,
  };
}

export function promptPlatform(
  run: Pick<AgentRun, "delivery" | "location">,
  promptMode: PromptMode,
): Platform {
  if (promptMode === "child_agent") return "local";
  if (
    promptMode === "thread" ||
    promptMode === "automation" ||
    promptMode === "lead"
  ) {
    return run.location?.provider === "slack" ? "slack" : "local";
  }
  return run.delivery && run.location?.provider === "slack" ? "slack" : "local";
}

export async function assemblePrompt(
  app: Pick<BaseContext, "paths"> &
    Pick<PluginsContext, "plugins"> &
    Pick<TurnStepsContext, "builtSystemPrompts"> &
    CoreHooksContext,
  args: {
    activeMcpCatalogs: ActiveMcpCatalogSummary[];
    bot: BotNames;
    forkPromptLocation?: SlackLocation | undefined;
    currentActor?: Actor | undefined;
    availableSkills: SkillMetadata[];
    configurationValues: Record<string, unknown>;
    contextContentParts: UserContentPart[];
    threadPrivacy?: ThreadPrivacy | undefined;
    space?: ThreadSpace | undefined;
    existingSessionPiMessages?: PiMessage[] | undefined;
    existingTurnMessages: PiMessage[];
    priorPiMessages?: PiMessage[] | undefined;
    promptSaved: boolean;
    promptMode: PromptMode;
    sender?: TurnInputSender | undefined;
    repositoryInstructions?: RepositoryInstructions | undefined;
    resumedFromSessionRecord: boolean;
    run: Pick<
      AgentRun,
      | "source"
      | "destination"
      | "dispatch"
      | "slackChannel"
      | "location"
      | "delivery"
    >;
    spanContext: LogContext;
    scriptTools: string;
    toolGuidance: Array<{
      name: string;
      promptGuidelines: AnyToolDefinition["promptGuidelines"];
      promptSnippet: AnyToolDefinition["promptSnippet"];
    }>;
    turnContext: PromptTurnContext;
    userContentParts: UserContentPart[];
  },
): Promise<PromptAssembly> {
  const source = args.run.source;
  const { loadsTurnContext, replayedPrompt, shouldPromptAgent } =
    planPromptReplay(args);
  const requestContentParts = args.userContentParts;
  const trimmedPrompt = shouldPromptAgent
    ? withoutTrailingUncheckpointedUserPrompt(
        args.priorPiMessages,
        requestContentParts,
      )
    : { messages: args.existingSessionPiMessages! };
  const promptHistoryMessages = trimmedPrompt.messages;
  const needsBootstrapContextForPrompt =
    shouldPromptAgent &&
    !replayedPrompt &&
    !hasRuntimeTurnContext(promptHistoryMessages);
  const platform = args.forkPromptLocation
    ? "slack"
    : promptPlatform(args.run, args.promptMode);
  const baseInstructions = await buildDeploymentSystemPrompt(
    app,
    platform,
    args.promptMode,
    args.bot,
  );
  const {
    askerTimezone,
    threadNotes,
    pluginUserPromptContributions,
    userCustomization,
    workspaces,
  } = args.turnContext;
  const sectionsMessage = loadsTurnContext
    ? systemSectionsUpdate(
        promptHistoryMessages,
        buildCapabilitySections({
          availableSkills: args.availableSkills,
          activeMcpCatalogs: args.activeMcpCatalogs,
          scriptTools: args.scriptTools,
          toolGuidance: args.toolGuidance,
          workspaces: workspaces ?? [],
          repliesOnWeb: Boolean(args.forkPromptLocation),
        }),
        trimmedPrompt.promptTimestamp ?? Date.now(),
      )
    : undefined;
  const turnContextPrompt = loadsTurnContext
    ? buildTurnContextPrompt({
        askerTimezone,
        threadNotes,
        includeSessionContext: needsBootstrapContextForPrompt,
        pluginPromptContributions: pluginUserPromptContributions,
        ...(args.sender ? { turnInput: args.sender } : undefined),
        userCustomization,
        runtime: {
          threadId: args.spanContext.threadId,
          slackChannel: args.run.slackChannel,
        },
        dispatch: args.run.dispatch
          ? {
              ...args.run.dispatch,
              destination: args.run.destination,
              source,
            }
          : undefined,
        actor: isUserActor(args.currentActor) ? args.currentActor : undefined,
        configuration: args.configurationValues,
        referenceFiles: listReferenceFiles(app.paths.home),
        space: args.space,
      })
    : null;
  const turnContextParts: UserContentPart[] = turnContextPrompt
    ? [{ type: "text", text: turnContextPrompt }]
    : [];
  const agentsInstructions = args.repositoryInstructions
    ? renderAgentsInstructionsForPrompt(
        promptHistoryMessages,
        args.repositoryInstructions,
      )
    : undefined;
  const contextContentParts = replayedPrompt?.contextContentParts ?? [
    ...turnContextParts,
    ...(agentsInstructions
      ? [{ type: "text" as const, text: agentsInstructions }]
      : []),
    ...args.contextContentParts,
  ];
  const userContentParts =
    replayedPrompt?.userContentParts ?? requestContentParts;

  const inputMessages = [
    {
      role: "system",
      content: [{ type: "text", text: baseInstructions }],
    },
    ...(sectionsMessage
      ? [
          {
            role: "system",
            content: [
              {
                type: "text",
                text: renderSystemMessageUpdate(sectionsMessage),
              },
            ],
          },
        ]
      : []),
    ...(contextContentParts.length > 0
      ? [
          {
            role: "user",
            content: contextContentParts.map((part) =>
              toObservablePromptPart(part),
            ),
          },
        ]
      : []),
    {
      role: "user",
      content: userContentParts.map((part) => toObservablePromptPart(part)),
    },
  ];
  const inputMessagesAttribute = serializeGenAiAttribute(
    args.threadPrivacy === "public"
      ? [
          {
            role: "system",
            parts: [{ type: "text", content: baseInstructions }],
          },
          ...(sectionsMessage
            ? [toCanonicalInputMessage(sectionsMessage)]
            : []),
          ...(contextContentParts.length > 0
            ? [
                {
                  role: "user",
                  parts: contextContentParts.flatMap((part) =>
                    part.type === "text"
                      ? [{ type: "text", content: part.text }]
                      : [],
                  ),
                },
              ]
            : []),
          {
            role: "user",
            parts: userContentParts.flatMap((part) =>
              part.type === "text"
                ? [{ type: "text", content: part.text }]
                : [],
            ),
          },
        ]
      : undefined,
  );

  return {
    baseInstructions,
    contextContentParts,
    inputMessages,
    inputMessagesAttribute,
    platform,
    ...(trimmedPrompt.promptTimestamp !== undefined
      ? { promptTimestamp: trimmedPrompt.promptTimestamp }
      : undefined),
    promptHistoryMessages,
    ...(sectionsMessage ? { sectionsMessage } : undefined),
    shouldPromptAgent,
    turnContexts: [
      ...(userCustomization
        ? [userCustomizationTurnContext(userCustomization)]
        : []),
      ...pluginUserPromptContributions.flatMap((contribution) =>
        contribution.context ? [contribution.context] : [],
      ),
    ],
    userContentParts,
  };
}
