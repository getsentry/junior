// The types of the host events that core itself writes into a Conversation's
// history. They are bookkeeping about Turns, never model context, and only
// core reads them.

/** The event type of a step fact. */
export const STEP_FACT_EVENT_TYPE = "turn_step_fact";

/** The event type that marks an input read by another input's message. */
export const INPUT_READ_EVENT_TYPE = "turn_input_read";

/**
 * Every host event type that core writes. A history reader that is not
 * core's skips each one.
 */
export const CORE_HOST_EVENT_TYPES: ReadonlySet<string> = new Set([
  STEP_FACT_EVENT_TYPE,
  INPUT_READ_EVENT_TYPE,
]);
