import { objectTypeSchema, type ObjectType } from "@sentry/junior-plugin-api";
import type { CredentialSubject } from "@/chat/credentials/context";
import type { EventTaskFacts } from "@/chat/events/watch-creator";

export type EventMailboxMetadata = {
  kind: "event";
  event: {
    eventKey: string;
    eventType: string;
    namespace: string;
    identifier: string;
    subscriptionId?: string;
    objectType?: ObjectType | undefined;
    trustedSummary?: string;
    status?: string;
    senderIdentityId?: string;
  };
  credentialSubject?: CredentialSubject;
  requesterIdentityId?: string;
  watchCreator?: unknown;
  task?: EventTaskFacts;
} & Record<string, unknown>;

export function isEventMailboxMetadata(
  value: unknown,
): value is EventMailboxMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record["kind"] !== "event") {
    return false;
  }
  if (
    record["requesterIdentityId"] !== undefined &&
    typeof record["requesterIdentityId"] !== "string"
  ) {
    return false;
  }
  const event = record["event"];
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return false;
  }
  const fields = event as Record<string, unknown>;
  return (
    typeof fields["eventKey"] === "string" &&
    typeof fields["eventType"] === "string" &&
    typeof fields["namespace"] === "string" &&
    typeof fields["identifier"] === "string" &&
    (fields["subscriptionId"] === undefined ||
      typeof fields["subscriptionId"] === "string") &&
    (fields["objectType"] === undefined ||
      objectTypeSchema.safeParse(fields["objectType"]).success) &&
    (fields["trustedSummary"] === undefined ||
      typeof fields["trustedSummary"] === "string") &&
    (fields["status"] === undefined || typeof fields["status"] === "string") &&
    (fields["senderIdentityId"] === undefined ||
      typeof fields["senderIdentityId"] === "string")
  );
}
