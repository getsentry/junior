// The queue topic of core's reply decisions for Slack thread messages with
// no mention. It has no imports, so the host's build-time queue route table
// can read it without loading runtime config.

/** Queue topic of the messages that ask for a thread's reply decision. */
export const SLACK_PASSIVE_ROUTE_TOPIC = "junior_slack_passive_route";
