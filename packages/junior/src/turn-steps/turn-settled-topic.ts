// The queue topic of settled core Turns. It has no imports, so the host's
// build-time queue route table can read it without loading runtime config.

/**
 * Queue topic of the messages that say a Turn ended and its Turn-ended work
 * settled: its replies are sent or given up, and main's end event is written.
 */
export const TURN_SETTLED_TOPIC = "junior_turn_settled";
