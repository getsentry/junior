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
} from "@/threads/actions/web-input";
import { stopThread } from "@/threads/actions/stop";
import type { ThreadEventStore } from "@/threads/history";
import { projectThreadMessages } from "@/threads/message-projection";
import { findViewerWebAuthorizations } from "@/threads/actions/pending-messages";
import type { ThreadStore } from "@/threads/store";
import type { WebAuthorizationCard } from "@/threads/web-authorization";
import type { EngineContext } from "@/core/engine-context";
import { mapBounded } from "@/fan-out";
import { runBestEffort } from "@/chat/logging";
import type { WaitUntilFn } from "@/wait-until";
import { ACP_REFRESH_IDLE_MS } from "./connection";
import { promptTurn } from "./prompt-turn";
import {
  readOpenTurnQuestions,
  readThreadQuestions,
  withQuestions,
} from "./questions";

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
  readMessages(threadId: string): Promise<ThreadMessage[]>;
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
  waitUntil: WaitUntilFn;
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
    | "coreRegistrations"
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
      options.waitUntil(() =>
        runBestEffort(
          async () => {
            await mapBounded(app.coreRegistrations, async ({ coreHooks }) => {
              await coreHooks?.personReplied?.({
                person: user,
                text,
                threadId,
              });
            });
          },
          "acp.person_replied.failed",
          { "gen_ai.conversation.id": threadId },
        ),
      );

      return {
        afterCursor: result.status === "duplicate" ? 0 : currentCursor,
        messageId: result.messageId,
        status: "accepted",
        turnId: threadTurnIdForMessage(result.messageId),
      };
    },

    async readMessages(threadId) {
      const [history, questions] = await Promise.all([
        options.eventStore.loadMessageHistory(threadId),
        readThreadQuestions(options.sql.db(), threadId),
      ]);
      const messages = projectThreadMessages(history).filter(
        (
          message,
        ): message is typeof message & {
          role: "assistant" | "user";
        } => message.role !== "system",
      );
      return withQuestions(messages, questions);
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
      const messages = page.events.flatMap((event): ThreadMessage[] => {
        const data = event.data;
        return data.type === "message" && isTurnReplyMessage(event, turnId)
          ? [
              {
                id: data.messageId,
                role: "assistant",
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
      if (terminalEvent && terminal && terminalEvent.seq > afterCursor) {
        const questions = await readOpenTurnQuestions(
          options.sql.db(),
          threadId,
          turnId,
        );
        messages.push(...withQuestions([], questions));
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
