export type SpanAttributes = Record<
  string,
  string | number | boolean | string[] | undefined
>;

export type Span = {
  setAttribute(key: string, value: string | number | boolean | string[]): void;
  setAttributes(attributes: SpanAttributes): void;
};

export type FailableSpan = Span & {
  fail(message: string): void;
};

export type TraceContext = { trace: string; baggage?: string };

export type WithSpanOptions = {
  spanName?: string;
  isExpectedError?: (error: unknown) => boolean;
  links?: readonly TraceContext[];
  newTrace?: boolean;
};

export interface EngineTracer {
  withSpan<T>(
    name: string,
    attributes: SpanAttributes,
    run: (span: FailableSpan) => Promise<T>,
    options?: WithSpanOptions,
  ): Promise<T>;
  activeTraceContext(): TraceContext | undefined;
  setActiveSpanAttributes(attributes: SpanAttributes): void;
  countMetric(name: string, attributes: SpanAttributes): void;
}
