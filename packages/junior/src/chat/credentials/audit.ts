import * as z from "zod";
import type { Source } from "@sentry/junior-plugin-api";
import {
  credentialUserSubjectId,
  type CredentialContext,
} from "@/chat/credentials/context";

const nonBlankStringSchema = z.string().min(1);

export const credentialAuditSourceSchema = z
  .object({
    kind: nonBlankStringSchema,
    automationId: nonBlankStringSchema.optional(),
    automationRunId: nonBlankStringSchema.optional(),
  })
  .strict();

export type CredentialAuditSource = z.output<
  typeof credentialAuditSourceSchema
>;

export function credentialAuditSource(source: Source): CredentialAuditSource {
  if (
    source.kind !== "scheduled_automation" &&
    source.kind !== "event_automation"
  ) {
    return { kind: source.kind };
  }
  const result: CredentialAuditSource = { kind: source.kind };
  if (source.automationId) result.automationId = source.automationId;
  if (source.automationRunId) result.automationRunId = source.automationRunId;
  return result;
}

export function credentialAuditAttributes(
  source: CredentialAuditSource | undefined,
): Record<string, string> {
  if (!source) return {};
  const attributes: Record<string, string> = {
    "app.source.kind": source.kind,
  };
  if (source.automationId) attributes["app.task.id"] = source.automationId;
  if (source.automationRunId) {
    attributes["app.task.run.id"] = source.automationRunId;
  }
  return attributes;
}

export function credentialAccount(
  lease: { authorization?: unknown },
  credentials: CredentialContext,
): "actor" | "app" {
  return lease.authorization && credentialUserSubjectId(credentials)
    ? "actor"
    : "app";
}
