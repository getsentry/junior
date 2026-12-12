import * as z from "zod";
import { defineOperation, readAnnotations } from "@/api/operation";
import { readThreadFeed } from "@/threads/list";
import { threadFeedQuerySchema } from "@/threads/schema/feed";
import { threadKindSchema } from "@/threads/schema/kind";
import { spaceRefSchema } from "@/spaces/schema/space";
import { mcpThread, mcpThreadSchema } from "@/api/mcp/thread";

const searchRowSchema = mcpThreadSchema.extend({
  kind: threadKindSchema.describe(
    "`automation` for an Automation run. `lead` for a Space's root that runs as a Lead. `thread` otherwise.",
  ),
  space: spaceRefSchema
    .optional()
    .describe(
      "The Space that it is in. Missing when it is in no Space, or when you may not read the Space.",
    ),
});

// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- `shape` is the Zod object API.
const feedQuery = threadFeedQuerySchema.shape;

/** Search the Threads that the viewer started or takes part in. */
export const searchThreadsOperation = defineOperation({
  name: "searchThreads",
  description:
    "Search your threads and return up to 50, newest activity first. Only threads that you started or take part in match. A text search also finds the root thread of each Space that you are a member of, whose title is the Space's name.",
  input: z.object({
    q: feedQuery.q.describe(
      "Text to search for in titles, summaries, and Annotation labels and titles.",
    ),
    status: feedQuery.status.describe(
      "Return threads that are not archived (default) or that are archived. A search ignores this filter.",
    ),
  }),
  output: z.object({ threads: z.array(searchRowSchema) }),
  annotations: readAnnotations,
  run: async (user, { q, status }, { app }) => {
    const feed = await readThreadFeed(app, { q, status, viewer: user });
    return {
      threads: feed.threads.map((row) => ({
        ...mcpThread(app, row),
        kind: row.kind,
        space: row.space ?? undefined,
      })),
    };
  },
  api: { method: "GET", path: "/api/threads/search" },
  mcp: { title: "Search threads", scope: "conversations:read" },
});
