export class SlackEventPersistenceError extends Error {
  override readonly cause: unknown;
  readonly saved: boolean;

  constructor(cause: unknown, saved: boolean) {
    super("Slack event durable persistence failed");
    this.name = "SlackEventPersistenceError";
    this.cause = cause;
    this.saved = saved;
  }
}
