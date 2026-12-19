import type {
  PluginRegistration,
  PromptMessage,
} from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { findSlackMentionedUserId } from "@/chat/slack/inbox-item-tools";
import { parentTodosField } from "./parent-agent";
import {
  latestSeenTodosVersion,
  renderTodoDelta,
  renderTodosReview,
  renderTodosSnapshot,
} from "./prompt";
import { deleteTodos, listTodos, todosDb } from "./store";
import { TODOS_REGISTRATION_NAME } from "./types";
import { createUpdateTodosTool } from "./tools/update";

const MAX_MESSAGE_CHARS = 8_000;

function todoEntries(text: string): string[] {
  return text.split(/\n(?=- TODO-)/);
}

function promptMessages(text: string | null): PromptMessage[] | undefined {
  if (!text) return undefined;
  const messages: PromptMessage[] = [];
  let current = "";
  for (const entry of todoEntries(text)) {
    if (current && current.length + entry.length + 1 > MAX_MESSAGE_CHARS) {
      messages.push({ text: current });
      current = entry;
    } else {
      current = current ? `${current}\n${entry}` : entry;
    }
  }
  messages.push({ text: current });
  return messages;
}

export function todosRegistration(
  app: Pick<
    AppContext,
    "apns" | "config" | "plugins" | "slackUsers" | "sql" | "state"
  >,
): PluginRegistration {
  return {
    manifest: {
      name: TODOS_REGISTRATION_NAME,
      displayName: "To-dos",
      description: "Durable work that outlives a Turn",
    },
    hooks: {
      tools: () => ({
        updateTodos: createUpdateTodosTool(app, undefined, (text, tenant) =>
          findSlackMentionedUserId(app, text, tenant),
        ),
      }),
      async userPrompt(ctx) {
        if (!ctx.threadId || !ctx.historyMessages) return undefined;
        const todos = await listTodos(app, app.sql, ctx.threadId);
        const history = ctx.historyMessages();
        return promptMessages(
          renderTodoDelta(todos, latestSeenTodosVersion(history)) ??
            renderTodosReview(todos, history),
        );
      },
      async compactionContext(ctx) {
        return promptMessages(
          renderTodosSnapshot(await listTodos(app, app.sql, ctx.threadId)),
        );
      },
      async purgeThreads(ctx) {
        await deleteTodos(todosDb(ctx.db), ctx.threadIds);
      },
      parentAgentField: () => parentTodosField(app),
    },
  };
}
