import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase, JuniorSqlExecutor } from "@/db/db";
import type { StateAdapter } from "chat";
import type { User } from "@sentry/junior-plugin-api";
import {
  canAddThreadMessages,
  readThreadAccessFromSql,
  type ThreadAccess,
} from "@/threads/access";
import {
  threadTurnIdForMessage,
  appendAndEnqueueWebMessage,
  recordWebThreadActivity,
  webActorFromUser,
} from "@/threads/web-input";
import { getAuthPausedThreadTurnId } from "@/chat/task-execution/mailbox-turn";
import { stopThread } from "@/threads/stop";
import { clearSlackPendingReactions } from "@/chat/task-execution/slack-work";
import type { ThreadEventStore } from "@/threads/history";
import { projectThreadMessages } from "@/threads/message-projection";
import { readMessageReactions } from "@/threads/reactions";
import type { ThreadStore } from "@/threads/store";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type { EngineContext } from "@/core/engine-context";
import { compat__promptTurn } from "./compat__prompt-turn";
import { getThread } from "@/chat/task-execution/store";
import { hasRunnableThreadWork } from "@/chat/task-execution/state";

const EVENT_PAGE_SIZE = 50;

type ThreadMessage = {
  id: string;
  role: "assistant" | "user";
  text: string;
};

function reactionMessage(messageId: string, emoji: string): ThreadMessage {
  return {
    id: `${messageId}:reaction:${emoji}`,
    role: "assistant",
    text: `:${emoji}:`,
  };
}

type PromptResult =
  | {
      afterCursor: number;
      messageId: string;
      status: "accepted";
      turnId: string;
    }
  | { status: "active" }
  | { status: "not_found" };

type TurnTerminal =
  | { outcome: "cancelled" | "completed"; status: "completed" }
  | { failureCode: string; status: "failed" };

type TurnPage = {
  cursor: number;
  messages: ThreadMessage[];
  terminal?: TurnTerminal;
};

export type AcpThreads = {
  cancel(args: {
    conversationId: string;
    user: User;
  }): Promise<"cancelled" | "not_found">;
  create(args: { conversationId: string; user: User }): Promise<void>;
  hasAccess(args: { conversationId: string; user: User }): Promise<boolean>;
  prompt(args: {
    conversationId: string;
    idempotencyKey: string;
    text: string;
    user: User;
  }): Promise<PromptResult>;
  readMessages(threadId: string): Promise<ThreadMessage[]>;
  readTurn(args: {
    afterCursor: number;
    conversationId: string;
    messageId: string;
    turnId: string;
  }): Promise<TurnPage>;
};

interface ThreadOptions {
  conversationStore?: ThreadStore | undefined;
  coreTurns?: Pick<EngineContext, "executor"> | undefined;
  eventStore: ThreadEventStore;
  queue: ThreadWorkQueue;
  sql: Pick<JuniorSqlExecutor, "db">;
  state: StateAdapter;
}

async function readAccess(
  db: JuniorDatabase,
  threadId: string,
  user: User,
): Promise<ThreadAccess | undefined> {
  return (await readThreadAccessFromSql(db, [threadId], user)).get(threadId);
}

async function hasThreadAccess(
  db: JuniorDatabase,
  threadId: string,
  user: User,
): Promise<boolean> {
  return Boolean((await readAccess(db, threadId, user))?.isParticipant);
}

async function turnTerminalIsReady(args: {
  conversationId: string;
  eventStore: ThreadEventStore;
  messageId: string;
  state: StateAdapter;
  terminalSeq: number;
  turnId: string;
}): Promise<boolean> {
  const thread = await getThread({
    conversationId: args.conversationId,
    state: args.state,
  });
  if (
    thread?.execution.pendingMessages.some(
      (message) => message.inboundMessageId === args.messageId,
    )
  ) {
    return false;
  }
  if (!thread || !hasRunnableThreadWork(thread)) {
    return true;
  }

  const later = await args.eventStore.query(args.conversationId, {
    afterSeq: args.terminalSeq,
    limit: 1,
    types: ["turn_started"],
  });
  return later.events.some(
    (event) =>
      event.data.type === "turn_started" && event.data.turnId !== args.turnId,
  );
}

async function latestEventCursor(
  eventStore: ThreadEventStore,
  threadId: string,
): Promise<number> {
  const page = await eventStore.query(threadId, { limit: 1 });
  return page.events.at(-1)?.seq ?? 0;
}

export function createAcpThreads(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  options: ThreadOptions,
): AcpThreads {
  return {
    async cancel({ conversationId, user }) {
      if (!(await hasThreadAccess(options.sql.db(), conversationId, user))) {
        return "not_found";
      }
      const stopped = await stopThread(app, {
        conversationId,
        conversationStore: options.conversationStore,
        queue: options.queue,
        state: options.state,
      });
      if (stopped.status === "requested") {
        await clearSlackPendingReactions(app, {
          getSlackAdapter: () => app.slackAdapter(),
          messages: stopped.pendingMessages,
          state: options.state,
        });
      }
      return "cancelled";
    },

    async create({ conversationId, user }) {
      await recordWebThreadActivity(app, {
        actor: webActorFromUser(user),
        conversationId,
        conversationStore: options.conversationStore,
        nowMs: Date.now(),
        rootVisibility: "private",
      });
    },

    async hasAccess({ conversationId, user }) {
      return await hasThreadAccess(options.sql.db(), conversationId, user);
    },

    async prompt({ conversationId, idempotencyKey, text, user }) {
      const access = await readAccess(options.sql.db(), conversationId, user);
      if (!canAddThreadMessages(access)) {
        return { status: "not_found" };
      }
      const currentCursor = await latestEventCursor(
        options.eventStore,
        conversationId,
      );
      if (await getAuthPausedThreadTurnId(app, conversationId)) {
        return { status: "active" };
      }
      const result = await appendAndEnqueueWebMessage(
        app,
        {
          actor: webActorFromUser(user),
          conversationId,
          idempotencyKey,
          message: text,
        },
        {
          conversationStore: options.conversationStore,
          exclusive: true,
          queue: options.queue,
          state: options.state,
        },
      );
      if (result.status === "active") return { status: "active" };

      return {
        afterCursor: result.status === "duplicate" ? 0 : currentCursor,
        messageId: result.messageId,
        status: "accepted",
        turnId: threadTurnIdForMessage(result.messageId),
      };
    },

    async readMessages(threadId) {
      const history = await options.eventStore.loadMessageHistory(threadId);
      const messages = projectThreadMessages(history)
        .filter(
          (
            message,
          ): message is typeof message & {
            role: "assistant" | "user";
          } => message.role !== "system",
        )
        .map(({ id, role, text }) => ({ id, role, text }));
      const reactions = await readMessageReactions(
        options.sql.db(),
        threadId,
        messages.map((message) => message.id),
      );
      return messages.flatMap((message) => [
        message,
        ...(reactions.get(message.id) ?? []).map((emoji) =>
          reactionMessage(message.id, emoji),
        ),
      ]);
    },

    async readTurn({
      afterCursor,
      conversationId,
      messageId,
      turnId: mainTurnId,
    }) {
      const promptTurn = await compat__promptTurn(options.coreTurns, {
        conversationId,
        messageId,
        mainTurnId,
      });
      if (promptTurn.kind === "cancelled") {
        return {
          cursor: afterCursor,
          messages: [],
          terminal: { outcome: "cancelled", status: "completed" },
        };
      }
      if (promptTurn.kind === "waiting") {
        return { cursor: afterCursor, messages: [] };
      }
      const { turnId } = promptTurn;
      const page = await options.eventStore.query(conversationId, {
        afterSeq: afterCursor,
        limit: EVENT_PAGE_SIZE,
        types: ["message", "reaction_added", "turn_completed", "turn_failed"],
      });
      const cursor = page.events.at(-1)?.seq ?? afterCursor;
      const assistantPrefix = `${turnId}:assistant:`;
      const messages = page.events.flatMap((event) => {
        const data = event.data;
        if (data.type === "reaction_added") {
          return data.messageId === messageId
            ? [reactionMessage(messageId, data.emoji)]
            : [];
        }
        return data.type === "message" &&
          data.role === "assistant" &&
          data.messageId.startsWith(assistantPrefix)
          ? [
              {
                id: data.messageId,
                role: "assistant" as const,
                text: data.text,
              },
            ]
          : [];
      });

      let terminal: TurnTerminal | undefined;
      const terminalEvent = await options.eventStore.loadByIdempotencyKey(
        conversationId,
        `turn:${turnId}:terminal`,
      );
      if (
        terminalEvent &&
        terminalEvent.seq <= cursor &&
        (await turnTerminalIsReady({
          conversationId,
          eventStore: options.eventStore,
          messageId,
          state: options.state,
          terminalSeq: terminalEvent.seq,
          turnId,
        }))
      ) {
        const data = terminalEvent.data;
        if (data.type === "turn_completed" && data.turnId === turnId) {
          terminal = {
            outcome: data.outcome === "cancelled" ? "cancelled" : "completed",
            status: "completed",
          };
        } else if (data.type === "turn_failed" && data.turnId === turnId) {
          terminal = { failureCode: data.failureCode, status: "failed" };
        }
      }
      const turnPage: TurnPage = { cursor, messages };
      if (terminal) turnPage.terminal = terminal;
      return turnPage;
    },
  };
}
