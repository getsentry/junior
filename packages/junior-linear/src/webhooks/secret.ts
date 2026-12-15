export function linearWebhookSecret(): string | undefined {
  return process.env["LINEAR_WEBHOOK_SECRET"]?.trim() || undefined;
}
