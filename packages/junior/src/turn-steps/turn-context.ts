// The Turn context of a core Turn: main's `<runtime-turn-context>` block,
// one user message before the inputs of the step that starts the prompt. It
// holds the plugin prompt contributions, such as recalled memories, the
// Conversation notes, the sender's user customization and timezone, and the
// session context until the history has it.
import { destinationSchema, type Destination } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { artifactCommentsText } from "@/artifacts/comments";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { isUserActor } from "@/chat/actor";
import {
  getDispatchIdForConversation,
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
import { resolveConversationConfiguration } from "@/chat/configuration/conversation";
import { ownLocalDestination } from "@/conversations/destination";
import { loadTurnConversationNotes } from "@/conversations/notes";
import { locationSchema, type Location } from "@/conversations/location";
import { getPluginUserPromptContributions } from "@/chat/plugins/hooks/prompt";
import type { PluginTurnContext } from "@/chat/plugins/prompt";
import { pluginPromptHistoryMessages } from "@/chat/plugins/prompt-history-messages";
import { readIdentityByIdFromSql } from "@/chat/plugins/viewer";
import { hasRuntimeTurnContext } from "@/chat/pi/transcript";
import { buildTurnContextPrompt } from "@/chat/prompt";
import { getLocationConfigurationService } from "@/chat/runtime/thread-state";
import { readConversationSpace } from "@/spaces/configuration";
import {
  resolveSlackConversationContext,
  type SlackConversationContext,
} from "@/chat/slack/conversation-context";
import type { EngineContext } from "@/core/engine-context";
import {
  fragment,
  loader,
  skip,
  type PromptBuildContext,
} from "@/core/prompt/layout";
import { findTurnDestination, type UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorConversations } from "@/db/schema";
import type { TurnDestination } from "@/db/schema/turn-inbox";
import { turnInputPayloadSchema } from "./input-payload";
import { findStepToolPlan } from "./tool-plan";
import { readsSteeredInputs } from "./steered-inputs";
import { readTurnConversation } from "./turn-behavior";
import {
  findTurnRequester,
  instructionText,
  type TurnRequester,
} from "./requester";
import { inputSource } from "./input-source";
import { promptContextEvents } from "./prompt-context-events";

// Main gives each plugin hook its own timeout, so this only bounds a stuck
// load.
const TURN_CONTEXT_TIMEOUT_MS = 15_000;

// Where the Turn acts: its Destination, else its Slack Location's thread,
// else the Conversation's local Destination. Core keeps a Destination of a
// platform that plugins do not know, and Delivery fails it.
function turnDestination(
  conversationId: string,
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
  return ownLocalDestination(conversationId);
}

/** Reads where the Turn acts, and its Conversation's Location. */
export async function readTurnDestination(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
): Promise<{ destination: Destination; location: Location | undefined }> {
  const [destination, [conversation]] = await Promise.all([
    findTurnDestination({ executor }, turn.turnId),
    executor
      .db()
      .select({ location: juniorConversations.location })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, turn.conversationId)),
  ]);
  const location = conversation?.location
    ? locationSchema.parse(conversation.location)
    : undefined;
  return {
    destination: turnDestination(turn.conversationId, destination, location),
    location,
  };
}

/**
 * Main's configuration of a Turn: the install defaults, the channel or DM of
 * a Slack Destination, then the Conversation's Space.
 */
export async function resolveTurnConfiguration(
  app: AppContext,
  conversationId: string,
  destination: Destination,
): Promise<Record<string, unknown>> {
  return await resolveConversationConfiguration(app, {
    conversationId,
    locationConfiguration:
      destination.platform === "slack"
        ? getLocationConfigurationService(app, destination)
        : undefined,
  });
}

/**
 * What the Turn context reads: the database and the app's services. Without
 * attachment storage, as in the local CLI, the Turn has no file tools that
 * store attachments, as on main.
 */
export type TurnContextDeps = Pick<EngineContext, "executor"> & {
  app: AppContext;
  attachmentStorage?: AttachmentStorage | undefined;
};

/**
 * Main's request text: what people typed or commented, a parent agent's
 * task, an Automation run's instructions, and what a runtime input asks.
 * Other input, such as an Event, asks nothing.
 */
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

// The context that main gives plugin prompt hooks: the Turn requester's
// Source and Actor, and where the Turn acts, as a Slack Destination's
// channel with no thread (`chat/agent/tools.ts:214`). The hooks keep only an
// Actor of the Source's platform.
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

// Main's Slack facts for the Turn's newest Slack input, as main's Slack Turn
// reads them for its newest message. An input that ingress saved before it
// kept them has the channel's id only, as main has when Slack gives nothing.
// An input with no facts, such as an Automation run's, gets the bot's user id
// from the Slack adapter, as main's Turn reads it.
function slackConversation(
  app: Pick<AppContext, "slackAdapter">,
  inputs: TurnRequester["inputs"],
  location: Location | undefined,
): SlackConversationContext | undefined {
  if (location?.provider !== "slack") return undefined;
  const facts = inputs
    .map(({ payload }) => payload.slackChannel)
    .filter((channel) => channel !== undefined)
    .at(-1);
  return resolveSlackConversationContext({
    botUserId: facts?.botUserId ?? app.slackAdapter().botUserId,
    channelId: location.channelId,
    channelName: facts?.name,
    channelTopic: facts?.topic,
    channelDescription: facts?.description,
    channelType: facts?.channelType,
  });
}

// Main's loader reads the compat `turn_started` and `turn_failed` rows, and
// gives every step of a Turn the same notes. So only the step that reads the
// Turn's first inputs shows them. It need not be step 0: that step can close
// an earlier Turn's dangling tool calls.
async function loadNotes(
  app: Pick<AppContext, "stores">,
  { turn, inputs }: PromptBuildContext,
  turnInputs: TurnRequester["inputs"],
): Promise<string[] | undefined> {
  if (turnInputs.length > inputs.length) return undefined;
  return await loadTurnConversationNotes(app, {
    conversationId: turn.conversationId,
    turnId: turn.turnId,
  });
}

// Loads the Turn context and renders main's block, or null when no section
// has anything for this step, with the plugin prompt contexts in it.
// Rendering reads the app's reference files, so it runs here and the fragment
// stays pure.
async function loadTurnContext(
  deps: TurnContextDeps,
  ctx: PromptBuildContext,
): Promise<{ text: string | null; contexts: PluginTurnContext[] }> {
  const requester = await findTurnRequester(deps, ctx.turn);
  const [{ context, location }, { behavior }] = await Promise.all([
    promptHookContext(deps, ctx, requester),
    readTurnConversation(deps, ctx.turn, requester.requester),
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
    // Only the session context shows the configuration.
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
      ? readConversationSpace(deps.app, ctx.turn.conversationId)
      : undefined,
  ]);
  const text = buildTurnContextPrompt({
    askerTimezone,
    configuration,
    conversationNotes,
    disabledTools: findStepToolPlan(deps.app, ctx.turn)?.disabledTools,
    includeSessionContext,
    pluginPromptContributions,
    userCustomization,
    runtime: {
      slackConversation: behavior.slackFacts
        ? slackConversation(deps.app, requester.inputs, location)
        : undefined,
    },
    actor: isUserActor(actor) ? actor : undefined,
    referenceFiles: listReferenceFiles(deps.app.paths.home),
    turnInput: behavior.sender,
    dispatch,
    space,
  });
  // The same contexts, in the same order, as main's prompt stores.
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

// As main's `<dispatch>` block (chat/agent/prompt.ts:780), a Turn that a
// dispatch requested, such as an Automation run, shows the dispatch record's
// routing, Source and Destination.
async function loadDispatch(
  app: Pick<AppContext, "state">,
  conversationId: string,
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
  const dispatchId = getDispatchIdForConversation(conversationId);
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

// As main, only the step that starts the Turn's prompt gets a Turn context.
// A steered input joins the running prompt as its instruction alone (main's
// `buildSteeringPiMessage`, chat/agent/prompt.ts:346-363).
async function stepTurnContext(
  deps: TurnContextDeps,
  ctx: PromptBuildContext,
): Promise<{ text: string | null; contexts: PluginTurnContext[] }> {
  return (await readsSteeredInputs(deps, ctx))
    ? { text: null, contexts: [] }
    : await loadTurnContext(deps, ctx);
}

/** The name of the Turn context's fragment, which compaction reads. */
export const TURN_CONTEXT_FRAGMENT = "turn-context";

// A compaction at the Turn's start keeps the Turn context in the
// replacement's last message, as main's does, so the step after it sends
// the context only once.
function historyEndsWith(history: PromptBuildContext["history"], text: string) {
  const last = history.at(-1);
  return (
    last?.role === "user" &&
    Array.isArray(last.content) &&
    last.content.some((part) => part.type === "text" && part.text === text)
  );
}

/**
 * The fragment of the Turn context, which goes before the inputs. Core runs
 * its load only for a step that reads new inputs, and shows it only when
 * the step starts the Turn's prompt. A failed load leaves it out, and the
 * step goes on.
 */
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
