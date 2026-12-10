// The host's tracer for core: it records core's spans and metrics with the
// Sentry SDK. A trace context's `trace` is a `sentry-trace` header.
import * as Sentry from "@sentry/node";
import { getAgentNameAttributesForSpan } from "@/chat/logging";
import type {
  EngineTracer,
  FailableSpan,
  SpanAttributes,
  TraceContext,
  WithSpanOptions,
} from "@/core/telemetry";
import { compat__engineSpanAttributes } from "./compat__engine-telemetry";

const SENTRY_TRACE_PATTERN = /^([0-9a-f]{32})-([0-9a-f]{16})(?:-([01]))?$/;

function spanLink({ trace }: TraceContext) {
  const [, traceId, spanId, sampled] = SENTRY_TRACE_PATTERN.exec(trace) ?? [];
  return traceId && spanId
    ? [{ context: { traceId, spanId, traceFlags: sampled === "1" ? 1 : 0 } }]
    : [];
}

/** The trace context of the active span, so other work can link to it. */
export function activeTraceContext(): TraceContext | undefined {
  const trace = Sentry.getTraceData()["sentry-trace"];
  return trace ? { trace } : undefined;
}

/** Sets attributes on the active span, such as ids that a step learns late. */
export function setActiveSpanAttributes(attributes: SpanAttributes): void {
  Sentry.getActiveSpan()?.setAttributes(attributes);
}

/** Adds one to a counter metric. Metrics are not sampled, unlike spans. */
export function countMetric(name: string, attributes: SpanAttributes): void {
  Sentry.metrics.count(name, 1, { attributes });
}

// OpenTelemetry status code for an error.
const SPAN_STATUS_ERROR = 2;

/**
 * Runs `run` in a span whose op is `name`, and whose name is too by default.
 * The Sentry scope gives it the attributes of the bound log context.
 */
export function withSpan<T>(
  name: string,
  attributes: SpanAttributes,
  run: (span: FailableSpan) => Promise<T>,
  options: WithSpanOptions = {},
): Promise<T> {
  // startSpanManual, not startSpan: startSpan sets the error status on every
  // throw, including expected ones.
  const start = () =>
    Sentry.startSpanManual(
      {
        name: options.spanName ?? name,
        op: name,
        attributes: { ...getAgentNameAttributesForSpan(name), ...attributes },
        links: options.links?.flatMap(spanLink),
      },
      async (span) => {
        try {
          return await run({
            setAttribute: (key, value) => span.setAttribute(key, value),
            setAttributes: (values) => span.setAttributes(values),
            fail: (message) =>
              span.setStatus({ code: SPAN_STATUS_ERROR, message }),
          });
        } catch (error) {
          if (!options.isExpectedError?.(error)) {
            span.setStatus({
              code: SPAN_STATUS_ERROR,
              message: "internal_error",
            });
            span.setAttribute(
              "error.type",
              error instanceof Error ? error.name : typeof error,
            );
          }
          throw error;
        } finally {
          span.end();
        }
      },
    );
  return options.newTrace ? Sentry.startNewTrace(start) : start();
}

/** Records core's spans and metrics with the Sentry SDK. */
export const engineTracer: EngineTracer = {
  withSpan: (name, attributes, run, options) =>
    withSpan(
      name,
      { ...attributes, ...compat__engineSpanAttributes(name) },
      run,
      options,
    ),
  activeTraceContext,
  setActiveSpanAttributes,
  countMetric,
};
