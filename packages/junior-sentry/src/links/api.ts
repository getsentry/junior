import {
  createSentryClient,
  type SdkResult,
  type SentryClient,
} from "@sentry/api";
import type { PluginEgress } from "@sentry/junior-plugin-api";

export function sentryApi(
  egress: PluginEgress,
  origin: string,
  operation: string,
): SentryClient {
  return createSentryClient({
    baseUrl: origin,
    fetch: (input, init) =>
      egress.fetch({
        operation,
        provider: "sentry",
        request: new Request(input, init),
      }),
  });
}

export function sentryData<T>(
  result: SdkResult<T>,
  refused: readonly number[],
  what: string,
): T | null {
  if (!("error" in result)) return result.data;
  const status = result.response?.status;
  if (status === undefined) throw result.error;
  if (refused.includes(status)) return null;
  throw new Error(`Sentry ${what} failed with HTTP ${status}`, {
    cause: result.error,
  });
}
