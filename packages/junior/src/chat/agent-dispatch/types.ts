import type {
  DispatchOptions,
  DestinationVisibility,
  EventAutomationSource,
  PluginDispatchSource,
  ReplyAttribution,
  ScheduledAutomationSource,
  Source,
  SlackDestination,
  TaskOutcome,
} from "@sentry/junior-plugin-api";
import type {
  CredentialContext,
  CredentialSubject,
  CredentialSystemActor,
} from "@/chat/credentials/context";
import type { AgentDispatch } from "@/chat/agent/types";
import type { AgentTurnSurface } from "@/chat/task-execution/checkpoint";
import type { LocationConfigurationService } from "@/chat/configuration/types";

export type DispatchStatus =
  | "pending"
  | "running"
  | "awaiting_resume"
  | "completed"
  | "failed"
  | "blocked";

export type SlackDispatchOptions = Omit<DispatchOptions, "destination"> & {
  destination: SlackDestination;
  outcomes?: TaskOutcome[];
  skill?: string;
};

export interface BoundDispatchOptions extends Omit<
  SlackDispatchOptions,
  "credentialSubject"
> {
  credentialSubject?: CredentialSubject;
  source:
    | EventAutomationSource
    | PluginDispatchSource
    | ScheduledAutomationSource;
}

export interface DispatchRecord {
  actor: CredentialSystemActor;
  createdAtMs: number;
  credentialSubject?: CredentialSubject;
  destination: SlackDestination;
  destinationVisibility: DestinationVisibility;
  errorMessage?: string | undefined;
  id: string;
  idempotencyKey: string;
  input: string;
  metadata?: Record<string, string>;
  plugin: string;
  replyAttribution?: ReplyAttribution;
  resultMessageTs?: string;
  source: Source;
  outcomes?: TaskOutcome[];
  skill?: string;
  status: DispatchStatus;
  title?: string;
  updatedAtMs: number;
}

export interface DispatchProjection {
  errorMessage?: string;
  id: string;
  resultMessageTs?: string;
  status: DispatchStatus;
}

export interface DispatchCreateResult {
  record: DispatchRecord;
  status: "created" | "already_exists";
}

export type DispatchTurnResult =
  | { outcome: "awaiting_resume" }
  | {
      errorMessage?: string;
      outcome: "blocked" | "completed" | "failed";
      resultMessageTs?: string;
    }
  | { errorMessage?: string; outcome: "retryable" }
  | { outcome: "still_running" }
  | { outcome: "not_started" };

export interface DispatchTurnContext {
  disabledFeatures: readonly ["interactive-auth"];
  locationConfiguration: LocationConfigurationService;
  credentialContext: CredentialContext;
  dispatch: AgentDispatch;
  skipProviderDefaultConfig: true;
  source: Source;
  surface: Extract<AgentTurnSurface, "api">;
  turnId: string;
}
