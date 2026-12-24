import { isTurnReplyMessage } from "@/threads/turn-replies";
import { turnFailureLabels } from "@/threads/turn-failure-labels";
import type { AppContext } from "@/app/context-types";
import type { JuniorDatabase, JuniorSqlExecutor } from "@/db/db";
import type { StateAdapter } from "chat";
import type { User } from "@sentry/junior-plugin-api";
import { readThreadAccessFromSql } from "@/threads/access";
import { webActorFromUser } from "@/chat/actor";
import {
  threadTurnIdForMessage,
  appendAndEnqueueWebMessage,
} from "@/threads/web-input";
import { stopThread } from "@/threads/stop";
import type { ThreadEventStore } from "@/threads/history";
import { projectThreadMessages } from "@/threads/message-projection";
import { findViewerWebAuthorizations } from "@/threads/pending-messages";
import type { ThreadStore } from "@/threads/store";
import type { WebAuthorizationCard } from "@/threads/web-authorization";
import type { EngineContext } from "@/core/engine-context";
import { ACP_REFRESH_IDLE_MS } from "./connection";
import { promptTurn } from "./prompt-turn";
import { listAcpSessions, type AcpSessionPage } from "./session-list";
import { setThreadTitle } from "@/threads/sql/title";
import { juniorThreads } from "@/db/schema";
import { eq } from "drizzle-orm";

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
  signInLinks?: WebAuthorizationCard[];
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
  list(args: {
    cursor?: string | undefined;
    user: User;
  }): Promise<AcpSessionPage>;
  readMessages(threadId: string): Promise<ThreadMessage[]>;
  readTitle(threadId: string): Promise<string | undefined>;
  rename(args: {
    threadId: string;
    title: string;
    user: User;
  }): Promise<string | undefined>;
  readTurn(args: {
    afterCursor: number;
    threadId: string;
    messageId: string;
    turnId: string;
    user?: User | undefined;
  }): Promise<TurnPage>;
  signInLinks(args: {
    threadId: string;
    user: User;
  }): Promise<WebAuthorizationCard[]>;
};

interface ThreadOptions {
  threadStore?: ThreadStore | undefined;
  coreTurns: Pick<EngineContext, "executor">;
  eventStore: ThreadEventStore;
  sql: Pick<JuniorSqlExecutor, "db">;
  state: StateAdapter;
}

async function hasThreadAccess(
  db: JuniorDatabase,
  threadId: string,
  user: User,
): Promise<boolean> {
  const access = (await readThreadAccessFromSql(db, [threadId], user)).get(
    threadId,
  );
  return Boolean(access?.isParticipant);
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
  async function canUseSession(threadId: string, user: User) {
    return (
      (await hasThreadAccess(options.sql.db(), threadId, user)) ||
      (await ownsUnpromptedSession(options.state, threadId, user))
    );
  }

  return {
    async cancel({ threadId, user }) {
      if (!(await hasThreadAccess(options.sql.db(), threadId, user))) {
        return (await ownsUnpromptedSession(options.state, threadId, user))
          ? "cancelled"
          : "not_found";
      }
      await stopThread(app, {
        threadId,
        threadStore: options.threadStore,
        state: options.state,
      });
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
      return await canUseSession(threadId, user);
    },

    async prompt({ threadId, idempotencyKey, text, user }) {
      if (!(await canUseSession(threadId, user))) {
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
          rootVisibility: "private",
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

    async list({ cursor, user }) {
      return await listAcpSessions(options.sql.db(), {
        cursor,
        userId: user.id,
      });
    },

    async readTitle(threadId) {
      const [row] = await options.sql
        .db()
        .select({ title: juniorThreads.title })
        .from(juniorThreads)
        .where(eq(juniorThreads.threadId, threadId));
      return row?.title ?? undefined;
    },

    async rename({ threadId, title, user }) {
      if (!(await hasThreadAccess(options.sql.db(), threadId, user))) {
        return undefined;
      }
      return await setThreadTitle(app.sql, threadId, title);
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

    async readTurn({ afterCursor, threadId, messageId, user }) {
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
      const messages = page.events.flatMap((event) => {
        const data = event.data;
        return data.type === "message" && isTurnReplyMessage(event, turnId)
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
          terminal = {
            failureCode: turnFailureLabels(data).failureCode,
            status: "failed",
          };
        }
      }
      const turnPage: TurnPage = { cursor, messages };
      if (terminal) turnPage.terminal = terminal;
      if (turn.waiting && user) {
        turnPage.signInLinks = await findViewerWebAuthorizations(
          app,
          threadId,
          user,
        );
      }
      return turnPage;
    },

    async signInLinks({ threadId, user }) {
      return await findViewerWebAuthorizations(app, threadId, user);
    },
  };
}
