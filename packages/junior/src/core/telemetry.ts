// The spans and metrics that core records, and the tracer that records them.
// The host implements the tracer and passes it in `EngineContext`. Span and
// attribute names match the ones in TELEMETRY.md, so existing queries keep
// working.

/** Attribute values a span accepts. `undefined` values are not recorded. */
export type SpanAttributes = Record<
  string,
  string | number | boolean | string[] | undefined
>;

/** The part of a span that core code may change. */
export type Span = {
  setAttribute(key: string, value: string | number | boolean | string[]): void;
  setAttributes(attributes: SpanAttributes): void;
};

/** A span that core code may also mark as failed. */
export type FailableSpan = Span & {
  /** Sets the error status, for a failure that does not throw. */
  fail(message: string): void;
};

/**
 * The trace of one span, as sent with work to another host. The tracer
 * writes and reads both values; core only carries them.
 */
export type TraceContext = { trace: string; baggage?: string };

/** How `withSpan` starts its span. */
export type WithSpanOptions = {
  /** The span's name, when it is not its op. */
  spanName?: string;
  /**
   * Returns true for a throw that is a normal outcome, such as a timeout that
   * the caller handles. Only other throws set the error status.
   */
  isExpectedError?: (error: unknown) => boolean;
  /**
   * Spans in other traces that caused this one. The span stays in its own
   * trace.
   */
  links?: readonly TraceContext[];
  /** Starts the span in a new trace, even under an active span. */
  newTrace?: boolean;
};

/** Where core records its spans and metrics. The host implements it. */
export interface EngineTracer {
  /**
   * Runs `run` in a span whose op is `name`, and whose name is too by
   * default. A throw sets the error status, unless `isExpectedError` says it
   * is a normal outcome.
   */
  withSpan<T>(
    name: string,
    attributes: SpanAttributes,
    run: (span: FailableSpan) => Promise<T>,
    options?: WithSpanOptions,
  ): Promise<T>;
  /** The trace context of the active span, so other work can link to it. */
  activeTraceContext(): TraceContext | undefined;
  /** Sets attributes on the active span, such as ids learned late. */
  setActiveSpanAttributes(attributes: SpanAttributes): void;
  /** Adds one to a counter metric. Metrics are not sampled, unlike spans. */
  countMetric(name: string, attributes: SpanAttributes): void;
}
