import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import type { PromptMessage } from "@sentry/junior-plugin-api";
import type { CoreRegistration } from "@/chat/plugin-hooks/core-registration";
import { INBOX_SUBJECT_KINDS, subjectTodo } from "@/inbox-items/subjects";
import { findSlackMentionedUserId } from "@/chat/identities/slack-mentioned-user";
import { parentTodosField } from "./parent-agent";
import {
  latestSeenTodosVersion,
  renderTodoDelta,
  renderTodosReview,
  renderTodosSnapshot,
} from "./prompt";
import { deleteTodos, listTodos, setTodoStatusByUser, todosDb } from "./store";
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
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
): CoreRegistration {
  return {
    manifest: {
      name: TODOS_REGISTRATION_NAME,
      displayName: "To-dos",
      description: "Durable work that outlives a Turn",
    },
    coreHooks: {
      inboxItems: {
        subject: {
          kind: INBOX_SUBJECT_KINDS.todo,
          async close({ nowMs, status, subjectId, userId }) {
            const todo = subjectTodo({
              id: subjectId,
              kind: INBOX_SUBJECT_KINDS.todo,
            });
            if (!todo) return;
            await setTodoStatusByUser(app, app.sql, {
              ...todo,
              assignedOnly: true,
              nowMs,
              status: status === "done" ? "done" : "dropped",
              userId,
            });
          },
        },
      },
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
