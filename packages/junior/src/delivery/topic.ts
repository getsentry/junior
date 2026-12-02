// The queue topic of delivery. It has no imports, so the host's build-time
// queue route table can read it without loading runtime config.

/**
 * Queue topic of the messages that try one Destination's pending replies of a
 * Conversation again, after a retry wait or a held lock.
 */
export const DELIVERY_RETRY_TOPIC = "junior_delivery_retry";
