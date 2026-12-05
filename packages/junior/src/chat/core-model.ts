/**
 * Core model calls with required cost attribution.
 *
 * Core code calls the text, object, decision, embedding, web search, image,
 * and transcription models only through this module. Each call names its
 * operation and where its cost goes, so a new call site cannot drop its cost.
 * Plugins get the same rule through `chat/plugins/model.ts`.
 */
import type { AppContext } from "@/app/context-types";
import type { ZodTypeAny } from "zod";
import type * as z from "zod";
import {
  getCurrentConversationPrivacy,
  resolveConversationPrivacy,
  runWithConversationPrivacy,
} from "@/chat/conversation-privacy";
import { JUNIOR_NATIVE_EVENT_NAMESPACE } from "@/chat/conversations/structured-events";
import { runBestEffort } from "@/chat/logging";
import * as gateway from "@/chat/pi/client";
import { tracedModelStreamFor } from "@/chat/pi/model-streams";
import * as transcription from "@/chat/pi/transcription";
import { agentTurnCostUsd, extractGenAiUsageSummary } from "@/chat/usage";

// These operations store `costUsd` on their own event:
// `guardian_action_reviewed` and `passive_reply_routed`.
type CallerRecordedOperation = "guardian_action_review" | "passive_reply_route";

// The name of the cost event in the `junior` namespace. Conversation cost
// and the dashboard usage breakdown read these events.
type ConversationRecordedOperation =
  | "cache_warmup"
  | "conversation_catch_up"
  | "conversation_embedding"
  | "conversation_metadata"
  | "conversation_search_embedding"
  | "conversation_title"
  | "image_generation"
  | "image_prompt_enrichment"
  | "inbox_item_reply_match"
  | "run_title"
  | "task_title"
  | "tool_search_rerank"
  | "transcription"
  | "vision_summary"
  | "web_search";

/** No Conversation exists, such as an eval. The cost stays on the span. */
type NoConversation = { owner: "none" };

/**
 * The Conversation that pays for a call. The host appends one cost event to
 * it for each priced call.
 */
export type ConversationModelCost =
  | { conversationId: string; turnId?: string }
  | NoConversation;

/** The operation of one core model call and where its cost goes. */
type ModelCallAttribution =
  | { operation: ConversationRecordedOperation; cost: ConversationModelCost }
  | {
      operation: CallerRecordedOperation;
      /** `caller`: the caller stores the returned cost on its own event. */
      cost: { owner: "caller" } | NoConversation;
    };

// The app config gives the AI Gateway key, so callers do not pass it.
type Attributed<TParams> = Omit<TParams, "gatewayApiKey" | "promptName"> &
  ModelCallAttribution;

type ModelApp = Pick<AppContext, "config" | "stores">;

function gatewayParams<TParams extends ModelCallAttribution>(
  params: TParams,
): Omit<TParams, "cost" | "operation"> & { promptName: string } {
  const { cost: _cost, operation, ...rest } = params;
  return { ...rest, promptName: `junior.${operation}` };
}

async function recordCost(
  app: Pick<AppContext, "stores">,
  attribution: ModelCallAttribution,
  costUsd: number | undefined,
): Promise<void> {
  const { cost, operation } = attribution;
  if (costUsd === undefined || !("conversationId" in cost)) return;
  // A failed write is logged, not thrown, so it cannot discard a model
  // result that already succeeded.
  await runBestEffort(
    async () => {
      await app.stores.events.append(
        cost.conversationId,
        [
          {
            createdAtMs: Date.now(),
            data: {
              type: "structured_event",
              namespace: JUNIOR_NATIVE_EVENT_NAMESPACE,
              name: operation,
              version: 1,
              ...(cost.turnId ? { turnId: cost.turnId } : undefined),
              content: { costUsd },
            },
          },
        ],
        { activity: "preserve" },
      );
    },
    "model_cost.record.failed",
    { "gen_ai.prompt.name": `junior.${operation}` },
  );
}

/**
 * Run a model call in the privacy of the Conversation it names, so no call
 * site has to bind a scope. The Conversation's stored visibility decides; an
 * enclosing private scope can only narrow it. A call that names no
 * Conversation keeps the enclosing scope, else private.
 */
async function withCallPrivacy<T>(
  app: Pick<AppContext, "stores">,
  attribution: ModelCallAttribution,
  call: () => Promise<T>,
): Promise<T> {
  const current = getCurrentConversationPrivacy();
  const { cost } = attribution;
  let privacy = current ?? "private";
  if ("conversationId" in cost && current !== "private") {
    const stored = await app.stores.conversations.get({
      conversationId: cost.conversationId,
    });
    privacy = resolveConversationPrivacy({ visibility: stored?.visibility });
  }
  return await runWithConversationPrivacy(privacy, call);
}

/** Run a text completion and attribute its cost. */
export async function completeText(
  app: Pick<
    AppContext,
    "config" | "state" | "stores" | "gatewayProviderCopies"
  >,
  params: Attributed<
    Omit<Parameters<typeof gateway.completeText>[0], "stream">
  >,
): Promise<Awaited<ReturnType<typeof gateway.completeText>>> {
  const result = await withCallPrivacy(app, params, () =>
    gateway.completeText({
      ...gatewayParams(params),
      gatewayApiKey: app.config.aiGateway.apiKey,
      stream: tracedModelStreamFor(app),
    }),
  );
  await recordCost(
    app,
    params,
    agentTurnCostUsd(extractGenAiUsageSummary(result.message)),
  );
  return result;
}

/** Run a schema-constrained completion and attribute its cost. */
export async function completeObject<TSchema extends ZodTypeAny>(
  app: ModelApp,
  params: Attributed<Parameters<typeof gateway.completeObject<TSchema>>[0]>,
): Promise<{ costUsd?: number; object: z.infer<TSchema> }> {
  const result = await withCallPrivacy(app, params, () =>
    gateway.completeObject<TSchema>({
      ...gatewayParams(params),
      gatewayApiKey: app.config.aiGateway.apiKey,
    }),
  );
  await recordCost(app, params, result.costUsd);
  return result;
}

/** Answer decision questions and attribute the cost. */
export async function completeDecision<
  const TQuestions extends Parameters<
    typeof gateway.completeDecision
  >[0]["questions"],
>(
  app: ModelApp,
  params: Attributed<
    Parameters<typeof gateway.completeDecision<TQuestions>>[0]
  >,
): Promise<Awaited<ReturnType<typeof gateway.completeDecision<TQuestions>>>> {
  const result = await withCallPrivacy(app, params, () =>
    gateway.completeDecision<TQuestions>({
      ...gatewayParams(params),
      gatewayApiKey: app.config.aiGateway.apiKey,
    }),
  );
  await recordCost(app, params, result.costUsd);
  return result;
}

/** Embed texts with the configured embedding model and attribute the cost. */
export async function embedTexts(
  app: ModelApp,
  params: Omit<
    Parameters<typeof gateway.embedTexts>[0],
    "gatewayApiKey" | "metadata"
  > &
    ModelCallAttribution,
): Promise<Awaited<ReturnType<typeof gateway.embedTexts>>> {
  const { cost, operation: _operation, ...rest } = params;
  const result = await gateway.embedTexts({
    ...rest,
    gatewayApiKey: app.config.aiGateway.apiKey,
    ...("conversationId" in cost
      ? { metadata: { conversationId: cost.conversationId } }
      : undefined),
  });
  await recordCost(app, params, result.costUsd);
  return result;
}

/** Run one web search and attribute its cost. */
export async function searchWeb(
  app: ModelApp,
  params: Attributed<Parameters<typeof gateway.searchWeb>[0]>,
): Promise<Awaited<ReturnType<typeof gateway.searchWeb>>> {
  const result = await gateway.searchWeb({
    ...gatewayParams(params),
    gatewayApiKey: app.config.aiGateway.apiKey,
  });
  await recordCost(app, params, result.costUsd);
  return result;
}

/** Generate or edit images and attribute the cost. */
export async function generateImages(
  app: ModelApp,
  params: Omit<Parameters<typeof gateway.generateImages>[0], "gatewayApiKey"> &
    ModelCallAttribution,
): Promise<Awaited<ReturnType<typeof gateway.generateImages>>> {
  const { cost: _cost, operation: _operation, ...rest } = params;
  const result = await gateway.generateImages({
    ...rest,
    gatewayApiKey: app.config.aiGateway.apiKey,
  });
  await recordCost(app, params, result.costUsd);
  return result;
}

/** Transcribe speech in a file at a signed URL and attribute the cost. */
export async function transcribeFromUrl(
  app: ModelApp,
  params: Omit<
    Parameters<typeof transcription.transcribeFromUrl>[0],
    "conversationId" | "gatewayApiKey"
  > &
    ModelCallAttribution,
): Promise<Awaited<ReturnType<typeof transcription.transcribeFromUrl>>> {
  const { cost, operation: _operation, ...rest } = params;
  const result = await transcription.transcribeFromUrl({
    ...rest,
    gatewayApiKey: app.config.aiGateway.apiKey,
    ...("conversationId" in cost
      ? { conversationId: cost.conversationId }
      : undefined),
  });
  await recordCost(app, params, result.costUsd);
  return result;
}
