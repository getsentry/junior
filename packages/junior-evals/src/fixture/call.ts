import type { HarnessRun } from "vitest-evals/harness";
import type { ThreadReportStatus } from "@/api/schema";
import type { GatewayProgress } from "./gateway";
import type { HistoryItem, HistoryReply, Input } from "./inputs";
import type { RecordedThread } from "./recorded";
import type { Reply, ToolCall, Turn } from "./results";

export type TurnProgress =
  | GatewayProgress
  | { type: "reply"; text: string }
  | { type: "paused" };

export interface CallOptions {
  history?: HistoryItem[] | RecordedThread;
  onProgress?:
    | ((
        progress: TurnProgress,
        actions: { send(input: Input): Promise<void> },
      ) => void | Promise<void>)
    | undefined;
}

export interface Thread extends HarnessRun {
  conversationId: string;
  replies: Reply[];
  toolCalls: ToolCall[];
  reactions: string[];
  files: string[];
  statuses: string[];
  threadTitles: string[];
  title: string;
  archived: boolean;
  status: ThreadReportStatus;
  participantSlackUserIds: string[];
  authorizationPrompt?: string;
  compactions: number;
  compactionSummaries: string[];
  watchIds: string[];
  turns: Turn[];
  continue(input: Input | Input[], options?: CallOptions): Promise<Thread>;
  quickQuestion(reply: Reply | HistoryReply, quote: string): Promise<Thread>;
  child(conversationId: string): Promise<Thread>;
}

export type RunAgent = (
  input: Input | Input[],
  options?: CallOptions,
) => Promise<Thread>;
