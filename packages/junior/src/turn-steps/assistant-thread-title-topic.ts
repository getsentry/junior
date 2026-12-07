// The queue topic of core's Slack assistant thread titles. It has no imports,
// so the host's build-time queue route table can read it without loading
// runtime config.

/** Queue topic of the messages that set a Turn's assistant thread title. */
export const ASSISTANT_THREAD_TITLE_TOPIC = "junior_assistant_thread_title";
