import type {
  Event,
  EventData,
  PluginRegistration,
  Source,
  User,
} from "@sentry/junior-plugin-api";
import type { AuthorTrust } from "@/chat/author-trust";
import type { AgentSandbox } from "@/chat/agent/sandbox";

export interface EventMatchKeysInput {
  data?: EventData;
  eventTypes: string[];
  identifiers: string[];
  namespace: string;
}

export interface EventConsumer {
  hasMatch(events: Event[]): Promise<boolean>;
  matchKeys(input: EventMatchKeysInput): Promise<string[]>;
  receive(event: Event, author: AuthorTrust): Promise<{ startedWork: boolean }>;
}

export interface SettledDispatch {
  errorMessage?: string | undefined;
  id: string;
  metadata?: Record<string, string>;
  plugin: string;
  updatedAtMs: number;
}

export interface TurnStep {
  sandbox: Pick<AgentSandbox, "runActorCommand" | "sandboxRef" | "workspace">;
  threadId: string;
}

export interface TurnStepHooks {
  afterReply(): Promise<void>;
  afterToolCall(toolName: string): void;
  close(): Promise<void>;
}

export interface CoreRegistration extends PluginRegistration {
  coreHooks?: {
    dispatchExpired?(dispatch: SettledDispatch): Promise<void>;
    dispatchThreadReady?(input: {
      source: Source;
      threadId: string;
    }): Promise<void>;
    events?: EventConsumer;
    heartbeat?(nowMs: number): Promise<void>;
    personReplied?(reply: {
      person: User;
      text: string;
      threadId: string;
    }): Promise<void>;
    turnStep?(step: TurnStep): TurnStepHooks | undefined;
  };
}
