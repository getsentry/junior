import * as z from "zod";
import { githubRequest } from "../credential-support.js";

export class GitHubGraphqlError extends Error {
  readonly types: string[];

  constructor(message: string, types: string[]) {
    super(message);
    this.name = "GitHubGraphqlError";
    this.types = types;
  }
}

const graphqlFailureSchema = z.object({
  data: z.null().optional(),
  errors: z
    .array(z.object({ message: z.string(), type: z.string().optional() }))
    .min(1),
});

export async function githubGraphqlRequest(params: {
  body: unknown;
  signal?: AbortSignal;
  token: string;
}): Promise<unknown> {
  const response = await githubRequest("https://api.github.com", "/graphql", {
    ...params,
    method: "POST",
  });
  const failure = graphqlFailureSchema.safeParse(response);
  if (failure.success) {
    throw new GitHubGraphqlError(
      failure.data.errors
        .map((error) =>
          error.type ? `${error.type}: ${error.message}` : error.message,
        )
        .join("; "),
      failure.data.errors.flatMap((error) => (error.type ? [error.type] : [])),
    );
  }
  return response;
}
