export function sentryWebhookSecret(): string | undefined {
  return process.env["SENTRY_WEBHOOK_SECRET"]?.trim() || undefined;
}
