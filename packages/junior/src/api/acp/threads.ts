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
import { stopThread } from "@/threads/stop";
import { clearSlackPendingReactions } from "@/chat/ingress/slack-inbound-message";
import type { ThreadEventStore } from "@/threads/history";
import { projectThreadMessages } from "@/threads/message-projection";
import type { ThreadStore } from "@/threads/store";
import type { EngineContext } from "@/core/engine-context";
import { ACP_REFRESH_IDLE_MS } from "./connection";
import { promptTurn } from "./prompt-turn";

const EVENT_PAGE_SIZE = 50;

type ThreadMessage = {
  id: string;
  role: "assistant" | "user";
  text: string;
};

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
    threadId: string;
    user: User;
  }): Promise<"cancelled" | "not_found">;
  reserve(args: { threadId: string; user: User }): Promise<void>;
  hasAccess(args: { threadId: string; user: User }): Promise<boolean>;
  prompt(args: {
    threadId: string;
    idempotencyKey: string;
    text: string;
    user: User;
  }): Promise<PromptResult>;
  readMessages(threadId: string): Promise<ThreadMessage[]>;
  readTurn(args: {
    afterCursor: number;
    threadId: string;
    messageId: string;
    turnId: string;
  }): Promise<TurnPage>;
};

interface ThreadOptions {
  threadStore?: ThreadStore | undefined;
  coreTurns: Pick<EngineContext, "executor">;
  eventStore: ThreadEventStore;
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

function unpromptedSessionKey(threadId: string): string {
  return `junior:acp:v1:session:${threadId}:owner`;
}

async function ownsUnpromptedSession(
  state: StateAdapter,
  threadId: string,
  user: User,
): Promise<boolean> {
  return (await state.get(unpromptedSessionKey(threadId))) === user.id;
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
    | "threadTitles"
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
    async cancel({ threadId, user }) {
      if (!(await hasThreadAccess(options.sql.db(), threadId, user))) {
        return (await ownsUnpromptedSession(options.state, threadId, user))
          ? "cancelled"
          : "not_found";
      }
      const stopped = await stopThread(app, {
        threadId,
        threadStore: options.threadStore,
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

    async reserve({ threadId, user }) {
      await options.state.set(
        unpromptedSessionKey(threadId),
        user.id,
        ACP_REFRESH_IDLE_MS,
      );
    },

    async hasAccess({ threadId, user }) {
      return (
        (await hasThreadAccess(options.sql.db(), threadId, user)) ||
        (await ownsUnpromptedSession(options.state, threadId, user))
      );
    },

    async prompt({ threadId, idempotencyKey, text, user }) {
      let access = await readAccess(options.sql.db(), threadId, user);
      if (
        !access &&
        (await ownsUnpromptedSession(options.state, threadId, user))
      ) {
        await recordWebThreadActivity(app, {
          actor: webActorFromUser(user),
          threadId,
          threadStore: options.threadStore,
          nowMs: Date.now(),
          rootVisibility: "private",
        });
        access = await readAccess(options.sql.db(), threadId, user);
      }
      if (!canAddThreadMessages(access)) {
        return { status: "not_found" };
      }
      const currentCursor = await latestEventCursor(
        options.eventStore,
        threadId,
      );
      const result = await appendAndEnqueueWebMessage(
        app,
        {
          actor: webActorFromUser(user),
          threadId,
          idempotencyKey,
          message: text,
        },
        {
          threadStore: options.threadStore,
          exclusive: true,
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
      return projectThreadMessages(history)
        .filter(
          (
            message,
          ): message is typeof message & {
            role: "assistant" | "user";
          } => message.role !== "system",
        )
        .map(({ id, role, text }) => ({ id, role, text }));
    },

    async readTurn({ afterCursor, threadId, messageId }) {
      const turn = await promptTurn(options.coreTurns, {
        threadId,
        messageId,
      });
      if (turn.kind === "cancelled") {
        return {
          cursor: afterCursor,
          messages: [],
          terminal: { outcome: "cancelled", status: "completed" },
        };
      }
      if (turn.kind === "waiting") {
        return { cursor: afterCursor, messages: [] };
      }
      const { turnId } = turn;
      const page = await options.eventStore.query(threadId, {
        afterSeq: afterCursor,
        limit: EVENT_PAGE_SIZE,
        types: ["message", "turn_completed", "turn_failed"],
      });
      const cursor = page.events.at(-1)?.seq ?? afterCursor;
      const assistantPrefix = `${turnId}:assistant:`;
      const messages = page.events.flatMap((event) => {
        const data = event.data;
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
        threadId,
        `turn:${turnId}:terminal`,
      );
      if (terminalEvent && terminalEvent.seq <= cursor) {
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
