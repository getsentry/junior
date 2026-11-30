// The queue topics of core Turns. They have no imports, so the host's
// build-time queue route table can read them without loading runtime config.

/** Queue topic of the messages that wake a Conversation's Turn work. */
export const TURN_WAKE_TOPIC = "junior_turn_wake";

/** Queue topic of the messages that say a Turn ended. */
export const TURN_ENDED_TOPIC = "junior_turn_ended";
