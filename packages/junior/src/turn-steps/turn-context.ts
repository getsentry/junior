// The Turn context of a core Turn: main's `<runtime-turn-context>` block,
// one user message before the inputs of each step that reads new inputs. It
// holds the plugin prompt contributions, such as recalled memories, the
// Conversation notes, the sender's user customization and timezone, and the
// session context until the history has it.
import {
  destinationSchema,
  type Destination,
  type Source,
} from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { isUserActor } from "@/chat/actor";
import {
  loadAskerTimezone,
  loadUserCustomization,
  type PromptHookContext,
} from "@/chat/agent/prompt";
import { ownLocalDestination } from "@/chat/conversations/destination";
import { loadTurnConversationNotes } from "@/chat/conversations/notes";
import { isPersonSource } from "@/chat/conversations/kind-behavior";
import { locationSchema, type Location } from "@/chat/conversations/location";
import { getPluginUserPromptContributions } from "@/chat/plugins/hooks/prompt";
import { pluginPromptHistoryMessages } from "@/chat/plugins/prompt-history-messages";
import { readIdentityByIdFromSql } from "@/chat/plugins/viewer";
import { hasRuntimeTurnContext } from "@/chat/pi/transcript";
import { buildTurnContextPrompt } from "@/chat/prompt";
import type { EngineContext } from "@/core/engine-context";
import {
  fragment,
  loader,
  skip,
  type PromptBuildContext,
} from "@/core/prompt/layout";
import { findTurnDestination } from "@/core/turn/inbox";
import { juniorConversations, juniorTurnInbox } from "@/db/schema";
import type { TurnDestination } from "@/db/schema/turn-inbox";
import { turnInputPayloadSchema } from "./input-payload";

// Main gives each plugin hook its own timeout, so this only bounds a stuck
// load.
const TURN_CONTEXT_TIMEOUT_MS = 15_000;

/**
 * True when the input from this Source is a person's instruction: a person
 * Source's, or the local CLI's, whose text main also sends as a person's.
 */
export function isInstructionInput(source: Source): boolean {
  return isPersonSource(source) || source.kind === "local";
}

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

/** What the Turn context reads: the database and the app's services. */
export type TurnContextDeps = Pick<EngineContext, "executor"> & {
  app: AppContext;
};

// The context that main gives plugin prompt hooks: the latest input's Source
// and Actor, and where the Turn acts. The hooks keep only an Actor of the
// Source's platform.
async function promptHookContext(
  { executor, app }: TurnContextDeps,
  { turn, inputs }: PromptBuildContext,
): Promise<PromptHookContext> {
  // Every input of a Turn has the same Actor.
  const latest = inputs.at(-1)!;
  const { actor } = turnInputPayloadSchema.parse(latest.payload);
  const db = executor.db();
  const [[row], destination, [conversation]] = await Promise.all([
    db
      .select({ source: juniorTurnInbox.source })
      .from(juniorTurnInbox)
      .where(eq(juniorTurnInbox.id, latest.inputId)),
    findTurnDestination({ executor }, turn.turnId),
    db
      .select({ location: juniorConversations.location })
      .from(juniorConversations)
      .where(eq(juniorConversations.conversationId, turn.conversationId)),
  ]);
  if (!row) {
    throw new Error(`Input ${latest.inputId} has no inbox row`);
  }
  const location = conversation?.location
    ? locationSchema.parse(conversation.location)
    : undefined;
  return {
    app,
    conversationId: turn.conversationId,
    ...(location ? { locationId: location.id } : undefined),
    source: row.source,
    destination: turnDestination(turn.conversationId, destination, location),
    actor,
    resolveActorIdentity: () =>
      readIdentityByIdFromSql(db, latest.actorIdentityId),
    // Main's request text: what people asked. Other Sources ask nothing.
    userText: isInstructionInput(row.source)
      ? inputs
          .map(({ payload }) =>
            turnInputPayloadSchema.parse(payload).text.trim(),
          )
          .filter(Boolean)
          .join("\n\n")
      : "",
  };
}

// Loads the Turn context and renders main's block, or null when no section
// has anything for this step. Rendering reads the app's reference files, so
// it runs here and the fragment stays pure.
async function loadTurnContext(
  deps: TurnContextDeps,
  ctx: PromptBuildContext,
): Promise<string | null> {
  const context = await promptHookContext(deps, ctx);
  const { actor } = context;
  const [
    pluginPromptContributions,
    conversationNotes,
    userCustomization,
    askerTimezone,
  ] = await Promise.all([
    getPluginUserPromptContributions({
      context,
      historyMessages: (pluginName) =>
        pluginPromptHistoryMessages(ctx.history, pluginName),
      turnId: ctx.turn.turnId,
    }),
    // Main's loader reads the compat `turn_started` and `turn_failed` rows,
    // and gives every step of a Turn the same notes, so only the first step
    // shows them.
    ctx.turn.stepSeq === 0
      ? loadTurnConversationNotes({
          conversationId: ctx.turn.conversationId,
          turnId: ctx.turn.turnId,
        })
      : undefined,
    isUserActor(actor) ? loadUserCustomization(context) : undefined,
    loadAskerTimezone(actor, context),
  ]);
  return buildTurnContextPrompt({
    askerTimezone,
    conversationNotes,
    includeSessionContext: !hasRuntimeTurnContext(ctx.history),
    pluginPromptContributions,
    userCustomization,
    runtime: { conversationId: ctx.turn.conversationId },
    actor: isUserActor(actor) ? actor : undefined,
  });
}

/**
 * The fragment of the Turn context, which goes before the inputs. Core runs
 * its load only for a step that reads new inputs. A failed load leaves it
 * out, and the step goes on.
 */
export function turnContextFragment(deps: TurnContextDeps) {
  return fragment("turn-context", {
    loader: loader("turn-context", (ctx) => loadTurnContext(deps, ctx), {
      optional: true,
      timeoutMs: TURN_CONTEXT_TIMEOUT_MS,
    }),
    enabled: (ctx) => ctx.inputs.length > 0,
    format: (text) => {
      if (text === undefined) {
        return skip("The Turn context did not load");
      }
      if (text === null) {
        return skip("No section has context for this step");
      }
      return {
        role: "user" as const,
        content: [{ type: "text" as const, text }],
      };
    },
  });
}
