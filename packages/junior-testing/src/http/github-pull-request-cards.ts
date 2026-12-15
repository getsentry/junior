const ALIASED_OPERATIONS = new Set([
  "PullRequestCards",
  "PullRequestHeadFacts",
]);

export function pullRequestCardsResponse(
  body: { operationName?: string; variables?: Record<string, unknown> },
  cardOf: (number: number) => object | undefined,
): Response | undefined {
  if (!ALIASED_OPERATIONS.has(body.operationName ?? "")) return undefined;
  const variables = body.variables ?? {};
  const data: Record<string, { pullRequest: object } | null> = {};
  let known = false;
  for (let index = 0; `number${index}` in variables; index++) {
    const number = variables[`number${index}`];
    const card =
      variables[`owner${index}`] === "getsentry" &&
      variables[`name${index}`] === "junior" &&
      typeof number === "number"
        ? cardOf(number)
        : undefined;
    if (card) known = true;
    data[`p${index}`] = card ? { pullRequest: card } : null;
  }
  return known ? Response.json({ data }) : undefined;
}

export function checkRunCounts(states: string[]) {
  const counts = new Map<string, number>();
  for (const state of states) counts.set(state, (counts.get(state) ?? 0) + 1);
  return {
    nodes: [
      {
        commit: {
          statusCheckRollup: {
            contexts: {
              checkRunCountsByState: [...counts].map(([state, count]) => ({
                count,
                state,
              })),
            },
          },
        },
      },
    ],
  };
}
