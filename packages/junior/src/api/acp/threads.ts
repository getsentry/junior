import * as acp from "@agentclientprotocol/sdk";
import { isTurnReplyMessage } from "@/threads/turn-replies";
import { turnFailureLabels } from "@/threads/turn-failure-labels";
import type { AppContext } from "@/app/context-types";
import type { JuniorSqlExecutor } from "@/db/db";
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
import { listAcpSessions, type AcpSessionPage } from "./session-list";
import { setThreadTitle } from "@/threads/sql/title";
import { readThreadTitle } from "@/chat/notifications/thread-title";
import { fileMessages, messageContent } from "./files";
import type { PromptImage } from "./prompt-content";
import {
  placeByTime,
  readQuestionMessages,
  type TimedMessage,
} from "./questions";
import {
  toolUpdates,
  unfinishedToolUpdates,
  withoutEarlierToolResults,
} from "./tool-activity";
import { loadTurnStart, turnTerminalKey } from "@/threads/turn-lifecycle";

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
  updates: acp.SessionUpdate[];
  signInLinks?: WebAuthorizationCard[];
  terminal?: TurnTerminal;
};

export function messageUpdate(
  message: ThreadMessage,
  content: acp.ContentBlock = { type: "text", text: message.text },
): acp.SessionUpdate {
  return {
    sessionUpdate:
      message.role === "user" ? "user_message_chunk" : "agent_message_chunk",
    content,
    messageId: message.id,
  };
}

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
    images: PromptImage[];
    text: string;
    user: User;
  }): Promise<PromptResult>;
  list(args: {
    cursor?: string | undefined;
    user: User;
  }): Promise<AcpSessionPage>;
  readMessages(threadId: string): Promise<TimedMessage[]>;
  readMessageUpdates(
    threadId: string,
    message: TimedMessage,
  ): Promise<acp.SessionUpdate[]>;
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
  waitUntil: WaitUntilFn;
}

function unpromptedSessionKey(threadId: string): string {
  return `junior:acp:v1:session:${threadId}:owner`;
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
  async function sessionAccess(
    threadId: string,
    user: User,
  ): Promise<"none" | "participant" | "unprompted"> {
    const thread = (
      await readThreadAccessFromSql(options.sql.db(), [threadId], user)
    ).get(threadId);
    if (thread) return thread.isParticipant ? "participant" : "none";
    const ownerId = await options.state.get(unpromptedSessionKey(threadId));
    return ownerId === user.id ? "unprompted" : "none";
  }

  return {
    async cancel({ threadId, user }) {
      const access = await sessionAccess(threadId, user);
      if (access === "none") return "not_found";
      if (access === "participant") {
        await stopThread(app, {
          threadId,
          threadStore: options.threadStore,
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
      return (await sessionAccess(threadId, user)) !== "none";
    },

    async prompt({ threadId, idempotencyKey, images, text, user }) {
      if ((await sessionAccess(threadId, user)) === "none") {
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
          files: images,
          rootVisibility: "private",
        },
        {
          threadStore: options.threadStore,
          attachmentStorage: app.attachmentStorage,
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

    async list({ cursor, user }) {
      return await listAcpSessions(options.sql.db(), {
        cursor,
        userId: user.id,
      });
    },

    async readTitle(threadId) {
      return await readThreadTitle(options.sql.db(), threadId);
    },

    async rename({ threadId, title, user }) {
      if ((await sessionAccess(threadId, user)) !== "participant") {
        return undefined;
      }
      return await setThreadTitle(app.sql, threadId, title);
    },

    async readMessages(threadId) {
      const [history, questions, files] = await Promise.all([
        options.eventStore.loadMessageHistory(threadId),
        readQuestionMessages(options.sql.db(), threadId),
        options.eventStore.loadEventsOfType(threadId, "attachments_delivered"),
      ]);
      const messages = projectThreadMessages(history).filter(
        (
          message,
        ): message is typeof message & {
          role: "assistant" | "user";
        } => message.role !== "system",
      );
      const withFiles = messages.map((message) => ({
        ...message,
        files: message.meta?.attachments,
      }));
      return placeByTime(withFiles, [
        ...questions,
        ...files.flatMap((event) => fileMessages(app, threadId, event)),
      ]);
    },

    async readMessageUpdates(threadId, message) {
      const content = await messageContent(app, threadId, message);
      return content.map((block) => messageUpdate(message, block));
    },

    async readTurn({ afterCursor, threadId, messageId, user }) {
      const turn = await promptTurn(options.coreTurns, {
        threadId,
        messageId,
      });
      if (turn.kind === "cancelled") {
        return {
          cursor: afterCursor,
          updates: [],
          terminal: { outcome: "cancelled", status: "completed" },
        };
      }
      if (turn.kind === "waiting") {
        return { cursor: afterCursor, updates: [] };
      }
      const { turnId } = turn;
      const page = await options.eventStore.query(threadId, {
        afterSeq: afterCursor,
        limit: EVENT_PAGE_SIZE,
        types: [
          "message",
          "tool_execution_started",
          "assistant_message",
          "tool_result",
          "attachments_delivered",
          "turn_completed",
          "turn_failed",
        ],
      });
      const [turnStart, terminalEvent] = await Promise.all([
        page.events.length > 0
          ? loadTurnStart(app, threadId, turnId)
          : undefined,
        options.eventStore.loadByIdempotencyKey(
          threadId,
          turnTerminalKey(turnId),
        ),
      ]);
      const cursor = Math.max(
        page.events.at(-1)?.seq ?? afterCursor,
        turnStart?.seq ?? 0,
      );
      const events = await withoutEarlierToolResults(options.sql.db(), {
        events: turnStart
          ? page.events.filter(
              ({ seq }) =>
                seq > turnStart.seq && seq <= (terminalEvent?.seq ?? Infinity),
            )
          : [],
        threadId,
        turnId,
      });
      const updates = events.flatMap((event): acp.SessionUpdate[] => {
        const { data } = event;
        if (data.type === "message") {
          return isTurnReplyMessage(event, turnId)
            ? [
                messageUpdate({
                  id: data.messageId,
                  role: "assistant",
                  text: data.text,
                }),
              ]
            : [];
        }
        if (data.type === "attachments_delivered") {
          return fileMessages(app, threadId, event).map((message) =>
            messageUpdate(message),
          );
        }
        return toolUpdates(event, turnId);
      });

      let terminal: TurnTerminal | undefined;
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
        const [unfinished, questions] = await Promise.all([
          unfinishedToolUpdates(options.eventStore, threadId, {
            terminalSeq: terminalEvent.seq,
            turnId,
          }),
          readQuestionMessages(options.sql.db(), threadId, turnId),
        ]);
        updates.push(
          ...unfinished,
          ...questions.map((message) => messageUpdate(message)),
        );
      }
      const turnPage: TurnPage = { cursor, updates };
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
