const MARK = Symbol.for("junior-evals.fetchUsesGlobalDispatcher");

type MarkedFetch = typeof fetch & { [MARK]?: true };

export function useGlobalDispatcherForFetch(): void {
  const current = globalThis.fetch as MarkedFetch;
  if (current[MARK]) return;
  const replacement: MarkedFetch = (input, init) => {
    if (!init || !("dispatcher" in init)) return current(input, init);
    const { dispatcher: _ignored, ...rest } = init as RequestInit & {
      dispatcher?: unknown;
    };
    return current(input, rest);
  };
  replacement[MARK] = true;
  globalThis.fetch = replacement;
}
