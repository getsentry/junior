import type {
  Event,
  EventData,
  PluginCodeChanges,
  PluginInboxItems,
  PluginRegistration,
  PluginThreadChanges,
  Source,
} from "@sentry/junior-plugin-api";
import type { AuthorTrust } from "@/chat/author-trust";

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

export interface CoreRegistration extends PluginRegistration {
  coreHooks?: {
    dispatchExpired?(dispatch: SettledDispatch): Promise<void>;
    dispatchThreadReady?(input: {
      source: Source;
      threadId: string;
    }): Promise<void>;
    events?: EventConsumer;
    heartbeat?(nowMs: number): Promise<void>;
  };
}

export interface PluginServices {
  codeChanges(plugin: string): PluginCodeChanges;
  inboxItems(plugin: string, threadId: string): PluginInboxItems;
  threadChanges(plugin: string): PluginThreadChanges;
}
