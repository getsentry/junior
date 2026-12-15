const TYPED_QUERY_TERMS = 4;
const TYPED_QUERY_TOKENS = 16;
const FUZZY_QUERY_MIN_LENGTH = 3;

export type TypedQuery = {
  fuzzy?: string;
  prefix: string;
  tokens: string[];
};

export function parseTypedQuery(text: string): TypedQuery | undefined {
  const lower = text.toLowerCase();
  const terms = (lower.match(/[\p{L}\p{N}]+/gu) ?? []).slice(
    0,
    TYPED_QUERY_TERMS,
  );
  if (terms.length === 0) return undefined;
  const fuzzy = terms.join(" ");
  return {
    ...(fuzzy.length >= FUZZY_QUERY_MIN_LENGTH ? { fuzzy } : undefined),
    prefix: terms.map((term) => `${term}:*`).join(" & "),
    tokens: (lower.match(/[\p{L}\p{N}_-]+/gu) ?? []).slice(
      0,
      TYPED_QUERY_TOKENS,
    ),
  };
}
