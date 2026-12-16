export function vercelWebhookSecret(): string | undefined {
  return process.env["VERCEL_WEBHOOK_SECRET"]?.trim() || undefined;
}
