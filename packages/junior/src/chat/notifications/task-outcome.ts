import { logInfo, setSpanAttributes } from "@/chat/logging";
import type { PushNotificationKind, PushNotificationResult } from "./push";

type SkipReason =
  | "has_location"
  | "no_dashboard"
  | "no_reply"
  | "no_user"
  | "not_configured"
  | "outside_hours"
  | "provider_event"
  | "read"
  | "replies_off"
  | "slack_paused"
  | "waiting";

export function recordSkippedPush(
  kind: Extract<PushNotificationKind, "failed_turn" | "reply">,
  reason: SkipReason,
): void {
  setSpanAttributes({
    "app.notification.outcome": "skipped",
    "app.notification.skip_reason": reason,
  });
  logInfo(`notification.${kind}.skipped`, {
    "app.notification.skip_reason": reason,
  });
}

export function recordSentPush(result: PushNotificationResult): void {
  setSpanAttributes({
    "app.notification.outcome": "sent",
    "app.notification.devices": result.devices,
    "app.notification.delivered": result.delivered,
    "app.notification.failed": result.failed,
    "app.notification.removed": result.removed,
  });
}
