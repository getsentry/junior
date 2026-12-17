import * as Sentry from "@sentry/node";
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

export function activeTraceContext(): TraceContext | undefined {
  const trace = Sentry.getTraceData()["sentry-trace"];
  return trace ? { trace } : undefined;
}

export function setActiveSpanAttributes(attributes: SpanAttributes): void {
  Sentry.getActiveSpan()?.setAttributes(attributes);
}

export function countMetric(name: string, attributes: SpanAttributes): void {
  Sentry.metrics.count(name, 1, { attributes });
}

const SPAN_STATUS_ERROR = 2;

export function withSpan<T>(
  name: string,
  attributes: SpanAttributes,
  run: (span: FailableSpan) => Promise<T>,
  options: WithSpanOptions = {},
): Promise<T> {
  const start = () =>
    Sentry.startSpanManual(
      {
        name: options.spanName ?? name,
        op: name,
        attributes,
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
