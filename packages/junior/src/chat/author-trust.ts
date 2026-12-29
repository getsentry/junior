import type { SlackActor } from "@sentry/junior-plugin-api";

export type UntrustedReason =
  | "core_provider"
  | "domain_not_allowed"
  | "email_changed"
  | "email_not_allowed"
  | "inactive_member"
  | "invalid_email"
  | "no_single_link"
  | "no_workspace"
  | "unknown_author";

export interface EventAuthorFacts {
  bot?: true;
  handle: string;
  provider: string;
  text?: string;
}

export type AuthorTrust =
  | { status: "system" }
  | (EventAuthorFacts & {
      status: "trusted";
      actor?: SlackActor;
      identityId?: string;
    })
  | (EventAuthorFacts & { status: "untrusted"; reason: UntrustedReason });
