// The reviews that the review Watch evals send, by id, with the login that
// wrote each one.
const reviewers = new Map([
  [9_002, "octo-reviewer"],
  [9_003, "octo-requester"],
  [9_004, "octo-requester"],
  [9_005, "octo-requester"],
]);

/** Answer a REST read of a review by id, or 404 for a review no eval sends. */
export function reviewResponse(id: number): Response {
  const login = reviewers.get(id);
  return login
    ? Response.json({
        id,
        node_id: `PRR_eval${id}`,
        user: { login, type: "User" },
      })
    : Response.json({ message: "Not Found" }, { status: 404 });
}

/**
 * Answer a reaction call on a review's GraphQL node. A review body has no
 * REST reactions endpoint. Return undefined for any other query.
 */
export function reviewReactionResponse(body: {
  operationName?: string;
  variables?: Record<string, unknown>;
}): Response | undefined {
  const variables = body.variables ?? {};
  const id = /^PRR_eval(\d+)$/.exec(String(variables["subjectId"] ?? ""))?.[1];
  if (!id || !reviewers.has(Number(id))) return undefined;
  const reaction = { reaction: { content: variables["content"] } };
  switch (body.operationName) {
    case "ReviewReactions":
      return Response.json({ data: { node: { reactionGroups: [] } } });
    case "AddReviewReaction":
      return Response.json({ data: { addReaction: reaction } });
    case "RemoveReviewReaction":
      return Response.json({ data: { removeReaction: reaction } });
    default:
      return undefined;
  }
}
