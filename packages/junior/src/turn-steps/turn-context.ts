// The Turn context of a core Turn: main's `<runtime-turn-context>` block,
// one user message before the inputs of the step that starts the prompt. It
// holds the plugin prompt contributions, such as recalled memories, the
// Conversation notes, the sender's user customization and timezone, and the
// session context until the history has it.
import { leadContext } from "@/lead/context";
import { destinationSchema, type Destination } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { artifactCommentsText } from "@/artifacts/comments";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { isUserActor } from "@/chat/actor";
import {
  getDispatchIdForThread,
  getDispatchRecord,
} from "@/chat/agent-dispatch/store";
import { toolInvocationDestination } from "@/chat/agent/types";
import { buildDispatchRoutingContext } from "@/chat/agent-dispatch/work";
import { listReferenceFiles } from "@/chat/discovery";
import {
  loadAskerTimezone,
  loadUserCustomization,
  userCustomizationTurnContext,
  type PromptHookContext,
} from "@/chat/agent/prompt";
import { resolveThreadConfiguration } from "@/chat/configuration/thread";
import { ownLocalDestination } from "@/threads/destination";
import { loadTurnThreadNotes } from "@/threads/notes";
import { locationSchema, type Location } from "@/threads/location";
import { getPluginUserPromptContributions } from "@/chat/plugins/hooks/prompt";
import type { PluginTurnContext } from "@/chat/plugins/prompt";
import { pluginPromptHistoryMessages } from "@/chat/plugins/prompt-history-messages";
import { readIdentityByIdFromSql } from "@/chat/plugins/viewer";
import { hasRuntimeTurnContext } from "@/chat/pi/transcript";
import { buildTurnContextPrompt } from "@/chat/prompt";
import { getLocationConfigurationService } from "@/chat/runtime/thread-state";
import { readThreadSpace } from "@/spaces/configuration";
import {
  resolveSlackChannelContext,
  type SlackChannelContext,
} from "@/chat/slack/channel-context";
import type { EngineContext } from "@/core/engine-context";
import {
  fragment,
  loader,
  skip,
  type PromptBuildContext,
} from "@/core/prompt/layout";
import { findTurnDestination, type UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorThreads } from "@/db/schema";
import type { TurnDestination } from "@/db/schema/turn-inbox";
import { turnInputPayloadSchema } from "./input-payload";
import { readsSteeredInputs } from "./steered-inputs";
import { readTurnThread } from "./turn-behavior";
import {
  findTurnRequester,
  instructionText,
  type TurnRequester,
} from "./requester";
import { inputSource } from "./input-source";
import { promptContextEvents } from "./prompt-context-events";

const TURN_CONTEXT_TIMEOUT_MS = 15_000;

function turnDestination(
  threadId: string,
  destination: TurnDestination | null,
  location: Location | undefined,
): Destination {
  const parsed = destinationSchema.safeParse(destination);
  if (parsed.success) {
    return parsed.data;
  }
  if (location?.provider === "slack") {
    return {
      platform: "slack",
      teamId: location.teamId,
      channelId: location.channelId,
      ...(location.threadTs ? { threadTs: location.threadTs } : undefined),
    };
  }
  return ownLocalDestination(threadId);
}

export async function readTurnDestination(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
): Promise<{ destination: Destination; location: Location | undefined }> {
  const [destination, [conversation]] = await Promise.all([
    findTurnDestination({ executor }, turn.turnId),
    executor
      .db()
      .select({ location: juniorThreads.location })
      .from(juniorThreads)
      .where(eq(juniorThreads.threadId, turn.conversationId)),
  ]);
  const location = conversation?.location
    ? locationSchema.parse(conversation.location)
    : undefined;
  return {
    destination: turnDestination(turn.conversationId, destination, location),
    location,
  };
}

export async function resolveTurnConfiguration(
  app: AppContext,
  threadId: string,
  destination: Destination,
): Promise<Record<string, unknown>> {
  return await resolveThreadConfiguration(app, {
    conversationId: threadId,
    locationConfiguration:
      destination.platform === "slack"
        ? getLocationConfigurationService(app, destination)
        : undefined,
  });
}

export type TurnContextDeps = Pick<EngineContext, "executor"> & {
  app: AppContext;
  attachmentStorage?: AttachmentStorage | undefined;
};

export function requestText(
  inputs: Array<Pick<UnreadInput, "payload" | "source">>,
): string {
  return inputs
    .map(({ payload, source }) => {
      const parsed = turnInputPayloadSchema.parse(payload);
      if (parsed.runtimeInput) return parsed.runtimeInput.requestText ?? "";
      const typed = instructionText(parsed, inputSource(source));
      return parsed.artifactComments
        ? `${typed}\n\n${artifactCommentsText(parsed.artifactComments)}`
        : typed;
    })
    .map((text) => text.trim())
    .filter(Boolean)
    .join("\n\n");
}

async function promptHookContext(
  { executor, app }: TurnContextDeps,
  { turn, inputs }: PromptBuildContext,
  { requester }: TurnRequester,
): Promise<{ context: PromptHookContext; location: Location | undefined }> {
  const { destination, location } = await readTurnDestination(
    { executor },
    turn,
  );
  const context: PromptHookContext = {
    app,
    conversationId: turn.conversationId,
    ...(location ? { locationId: location.id } : undefined),
    source: requester.source,
    destination: toolInvocationDestination({
      destination,
      toolChannelId:
        destination.platform === "slack" ? destination.channelId : undefined,
    }),
    actor: requester.payload.actor,
    resolveActorIdentity: async () =>
      requester.actorIdentityId
        ? readIdentityByIdFromSql(app, executor.db(), requester.actorIdentityId)
        : undefined,
    userText: requestText(inputs),
  };
  return { context, location };
}

function slackChannelContext(
  app: Pick<AppContext, "slackAdapter">,
  inputs: TurnRequester["inputs"],
  location: Location | undefined,
): SlackChannelContext | undefined {
  if (location?.provider !== "slack") return undefined;
  const facts = inputs
    .map(({ payload }) => payload.slackChannel)
    .filter((channel) => channel !== undefined)
    .at(-1);
  return resolveSlackChannelContext({
    botUserId: facts?.botUserId ?? app.slackAdapter().botUserId,
    channelId: location.channelId,
    channelName: facts?.name,
    channelTopic: facts?.topic,
    channelDescription: facts?.description,
    channelType: facts?.channelType,
  });
}

async function loadNotes(
  app: Pick<AppContext, "stores">,
  { turn, inputs }: PromptBuildContext,
  turnInputs: TurnRequester["inputs"],
): Promise<string[] | undefined> {
  if (turnInputs.length > inputs.length) return undefined;
  return await loadTurnThreadNotes(app, {
    conversationId: turn.conversationId,
    turnId: turn.turnId,
  });
}

async function loadTurnContext(
  deps: TurnContextDeps,
  ctx: PromptBuildContext,
): Promise<{ text: string | null; contexts: PluginTurnContext[] }> {
  const requester = await findTurnRequester(deps, ctx.turn);
  const [{ context, location }, { behavior }] = await Promise.all([
    promptHookContext(deps, ctx, requester),
    readTurnThread(deps, ctx.turn, requester.requester),
  ]);
  const { actor } = context;
  const includeSessionContext = !hasRuntimeTurnContext(ctx.history);
  const [
    pluginPromptContributions,
    conversationNotes,
    userCustomization,
    askerTimezone,
    configuration,
    dispatch,
    space,
    requests,
  ] = await Promise.all([
    getPluginUserPromptContributions(deps.app, {
      context,
      historyMessages: (pluginName) =>
        pluginPromptHistoryMessages(ctx.history, pluginName),
      turnId: ctx.turn.turnId,
    }),
    loadNotes(deps.app, ctx, requester.inputs),
    isUserActor(actor) ? loadUserCustomization(deps.app, context) : undefined,
    loadAskerTimezone(deps.app, actor, context),
    includeSessionContext
      ? resolveTurnConfiguration(
          deps.app,
          ctx.turn.conversationId,
          context.destination,
        )
      : undefined,
    includeSessionContext
      ? loadDispatch(deps.app, ctx.turn.conversationId, requester)
      : undefined,
    includeSessionContext
      ? readThreadSpace(deps.app, ctx.turn.conversationId)
      : undefined,
    behavior.promptMode === "lead"
      ? leadContext(deps.app.sql.db(), ctx.turn.conversationId)
      : undefined,
  ]);
  const text = buildTurnContextPrompt({
    requests,
    askerTimezone,
    configuration,
    conversationNotes,
    includeSessionContext,
    pluginPromptContributions,
    userCustomization,
    runtime: {
      slackChannel: behavior.slackFacts
        ? slackChannelContext(deps.app, requester.inputs, location)
        : undefined,
    },
    actor: isUserActor(actor) ? actor : undefined,
    referenceFiles: listReferenceFiles(deps.app.paths.home),
    turnInput: behavior.sender,
    dispatch,
    space,
  });
  const contexts = [
    ...(userCustomization
      ? [userCustomizationTurnContext(userCustomization)]
      : []),
    ...pluginPromptContributions.flatMap((contribution) =>
      contribution.context ? [contribution.context] : [],
    ),
  ];
  return { text, contexts };
}

async function loadDispatch(
  app: Pick<AppContext, "state">,
  threadId: string,
  { requester }: TurnRequester,
) {
  const kind = requester.source.kind;
  if (
    kind !== "scheduled_automation" &&
    kind !== "event_automation" &&
    kind !== "plugin_dispatch"
  ) {
    return undefined;
  }
  const dispatchId = getDispatchIdForThread(threadId);
  const record = dispatchId
    ? await getDispatchRecord(app, dispatchId)
    : undefined;
  return record
    ? {
        ...buildDispatchRoutingContext(record).dispatch,
        destination: record.destination,
        source: record.source,
      }
    : undefined;
}

async function stepTurnContext(
  deps: TurnContextDeps,
  ctx: PromptBuildContext,
): Promise<{ text: string | null; contexts: PluginTurnContext[] }> {
  if (!(await readsSteeredInputs(deps, ctx)))
    return await loadTurnContext(deps, ctx);
  const requester = await findTurnRequester(deps, ctx.turn);
  const { behavior } = await readTurnThread(
    deps,
    ctx.turn,
    requester.requester,
  );
  const text =
    behavior.promptMode === "lead"
      ? await leadContext(deps.app.sql.db(), ctx.turn.conversationId)
      : null;
  return { text, contexts: [] };
}

export const TURN_CONTEXT_FRAGMENT = "turn-context";

function historyEndsWith(history: PromptBuildContext["history"], text: string) {
  const last = history.at(-1);
  return (
    last?.role === "user" &&
    Array.isArray(last.content) &&
    last.content.some((part) => part.type === "text" && part.text === text)
  );
}

export function turnContextFragment(deps: TurnContextDeps) {
  return fragment(TURN_CONTEXT_FRAGMENT, {
    loader: loader("turn-context", (ctx) => stepTurnContext(deps, ctx), {
      optional: true,
      timeoutMs: TURN_CONTEXT_TIMEOUT_MS,
    }),
    enabled: (ctx) => ctx.inputs.length > 0,
    format: (loaded, ctx) => {
      if (loaded === undefined) {
        return skip("The Turn context did not load");
      }
      if (loaded.text === null) {
        return skip("No section has context for this step");
      }
      if (historyEndsWith(ctx.history, loaded.text)) {
        return skip("The compacted history holds the Turn context");
      }
      return {
        message: {
          role: "user" as const,
          content: [{ type: "text" as const, text: loaded.text }],
        },
        events: promptContextEvents(ctx.turn.turnId, loaded.contexts),
      };
    },
  });
}
