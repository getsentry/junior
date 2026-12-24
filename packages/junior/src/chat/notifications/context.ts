import type { ApnsClient } from "@/chat/notifications/apns";

export interface NotificationsContext {
  apns: ApnsClient | undefined;
}
