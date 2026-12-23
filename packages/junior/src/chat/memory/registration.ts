import {
  defineJuniorPlugin,
  type PluginRegistration,
  type ToolRegistrationHookContext,
  withToolContext,
} from "@sentry/junior-plugin-api";
import { createMemoryAgent } from "./agent";
import { createMemoryApi } from "./api";
import { createMemoryCliCommand } from "./cli";
import { memoryArchiveTool } from "./tools/archive";
import { memoryCreateTool } from "./tools/create";
import { memoryListTool } from "./tools/list";
import { memoryRestoreTool } from "./tools/restore";
import { memorySearchTool } from "./tools/search";
import type { MemoryCreateToolContext } from "./tool-support";
import { processMemorySession } from "./process-session";
import { reembedMemories } from "./reembed";
import { createMemoryPromptContributions } from "./recall";
import { buildMemoryOperationalReport } from "./operational-report";
import { extractionCostFlow, memoryCostsByDay } from "./model-cost";
import {
  memoriesCapturedEvent,
  memoriesCapturedEventV1,
  memoriesCapturedEventV2,
  memoriesRecalledEvent,
} from "./events";
import { archiveExpiredMemoriesInAllScopes, memoryDb } from "./store";
import { createMemoryUserPage } from "./user-pages";
import type { AppContext } from "@/app/context-types";

const HEARTBEAT_REEMBED_BATCH_SIZE = 100;
const HEARTBEAT_REEMBED_BUDGET_MS = 15_000;
const HEARTBEAT_REEMBED_DONE_TTL_MS = 60 * 60 * 1_000;
const HEARTBEAT_EXPIRED_ARCHIVE_LIMIT = 100;

export interface MemoryOptions {
  disableRecall?: boolean;
  disableExtraction?: boolean;
  modelId?: string;
}

function memoryModelId(options: MemoryOptions): string | undefined {
  return options.modelId?.trim() || undefined;
}

function memoryToolContext(
  ctx: ToolRegistrationHookContext,
): MemoryCreateToolContext {
  const agent = createMemoryAgent(ctx.model);
  return {
    agent,
    ...(ctx.threadId ? { threadId: ctx.threadId } : undefined),
    ...(ctx.actor ? { actor: ctx.actor } : undefined),
    db: memoryDb(ctx.db),
    ...(ctx.embedder ? { embedder: ctx.embedder } : undefined),
    ...(ctx.locationId ? { locationId: ctx.locationId } : undefined),
    source: ctx.source,
    supersessionDecider: agent,
    users: ctx.users,
    ...(ctx.userText ? { userText: ctx.userText } : undefined),
  };
}

export const MEMORY_REGISTRATION_NAME = "memory";

export function createMemoryRegistration(
  options: MemoryOptions = {},
): PluginRegistration {
  const modelId = memoryModelId(options);
  return defineJuniorPlugin({
    manifest: {
      name: MEMORY_REGISTRATION_NAME,
      displayName: "Memory",
      description: "Long-term memory storage and recall",
    },
    model: modelId
      ? { structuredModelId: modelId }
      : { structuredModel: "default" },
    threadEvents: [
      memoriesCapturedEventV1,
      memoriesCapturedEventV2,
      memoriesCapturedEvent,
      memoriesRecalledEvent,
    ],
    cli: {
      commands: [createMemoryCliCommand()],
    },
    tasks: options.disableExtraction
      ? {}
      : {
          processSession: {
            async run(ctx) {
              await processMemorySession(ctx);
            },
          },
        },
    userPages: [createMemoryUserPage()],
    hooks: {
      async heartbeat(ctx) {
        const deadlineMs = Date.now() + HEARTBEAT_REEMBED_BUDGET_MS;
        const db = memoryDb(ctx.db);
        await archiveExpiredMemoriesInAllScopes({
          db,
          limit: HEARTBEAT_EXPIRED_ARCHIVE_LIMIT,
          nowMs: ctx.nowMs,
        });
        const reembedDoneKey = `reembed:done:${ctx.embedder.provider}:${ctx.embedder.model}`;
        if (await ctx.state.get(reembedDoneKey)) {
          return;
        }
        const reembed = await reembedMemories({
          batchSize: HEARTBEAT_REEMBED_BATCH_SIZE,
          db,
          deadlineMs,
          embedder: ctx.embedder,
        });
        if (reembed.done && reembed.embedded === 0) {
          await ctx.state.set(
            reembedDoneKey,
            true,
            HEARTBEAT_REEMBED_DONE_TTL_MS,
          );
        }
      },
      async operationalReport(ctx) {
        return await buildMemoryOperationalReport({
          db: memoryDb(ctx.db),
          extractionDays: memoryCostsByDay(
            ctx.eventStats,
            extractionCostFlow,
            90,
          ),
          nowMs: ctx.nowMs,
        });
      },
      apiRoutes(ctx) {
        return createMemoryApi({
          threadEvents: ctx.threadEvents,
          db: memoryDb(ctx.db),
          eventStats: ctx.eventStats,
          users: ctx.users,
        });
      },
      tools() {
        return withToolContext(
          {
            createMemory: memoryCreateTool,
            archiveMemory: memoryArchiveTool,
            restoreMemory: memoryRestoreTool,
            listMemories: memoryListTool,
            searchMemories: memorySearchTool,
          },
          memoryToolContext,
        );
      },
      disabledTools(ctx): Record<string, string> {
        if ("visibility" in ctx.source && ctx.source.visibility === "public") {
          return {};
        }
        const reason =
          "Only a person's message in a public Thread can write memory.";
        return {
          createMemory: reason,
          archiveMemory: reason,
          restoreMemory: reason,
        };
      },
      ...(!options.disableRecall
        ? {
            async userPrompt(ctx) {
              return await createMemoryPromptContributions({
                ...(ctx.threadId ? { threadId: ctx.threadId } : undefined),
                ...(ctx.actor ? { actor: ctx.actor } : undefined),
                db: memoryDb(ctx.db),
                embedder: ctx.embedder,
                events: ctx.events,
                ...(ctx.locationId
                  ? { locationId: ctx.locationId }
                  : undefined),
                loadHistory: ctx.loadHistory,
                log: ctx.log,
                reranker: ctx.reranker,
                setSpanAttributes: ctx.setSpanAttributes,
                source: ctx.source,
                text: ctx.text,
                users: ctx.users,
              });
            },
          }
        : undefined),
    },
  });
}

export function memoryRegistration(
  app: Pick<AppContext, "config">,
): PluginRegistration {
  return createMemoryRegistration(app.config.memory);
}
