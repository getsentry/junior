const EVENT_INBOUND_MESSAGE_PREFIX = "event:";

export function eventInboundMessageId(
  subscriptionId: string,
  eventKey: string,
): string {
  return `${EVENT_INBOUND_MESSAGE_PREFIX}${subscriptionId}:${eventKey}`;
}

export function isEventInboundMessageId(id: string): boolean {
  return id.startsWith(EVENT_INBOUND_MESSAGE_PREFIX);
}
