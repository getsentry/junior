import * as z from "zod";
import { defineOperation, readAnnotations } from "@/api/operation";
import { getDashboardSpaceLink } from "@/chat/dashboard-link";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { readThreadRollUps } from "@/threads/tree-state";
import { spaceReport } from "../access";
import { spaceListQuerySchema, spaceListSchema } from "../schema/space";
import { listSpaces } from "../store";
import { SPACES_TOOL_SOURCE } from "../tool-source";

/** List the viewer's Spaces, or every Space that they can see. */
export const listSpacesOperation = defineOperation({
  name: "listSpaces",
  description:
    "List the spaces that you are a member of, or with membership=all, every space that you can see.",
  input: spaceListQuerySchema,
  output: spaceListSchema,
  annotations: readAnnotations,
  run: async (viewer, query, { app }) => {
    const spaces = await listSpaces(app, viewer.id, query);
    // A Space shows the roll-up of its root's tree.
    const trees = await readThreadRollUps(
      app.sql.db(),
      spaces.map((space) => space.rootConversationId),
    );
    return {
      spaces: spaces.map((space) => ({
        ...spaceReport(space),
        treeState: trees.get(space.rootConversationId),
      })),
    };
  },
  api: { method: "GET", path: "/api/spaces" },
  agent: {
    exposure: "deferred",
    source: SPACES_TOOL_SOURCE,
    description:
      "List the Spaces that the person can see, by name: every public Space, and this conversation's own Space. A private Space shows only inside it. Archived Spaces are left out.",
    viewer: async (context) => {
      const user = (await context.resolveActorIdentity?.())?.user;
      if (!user) {
        throw new ToolInputError(
          "This person has no linked User, so they have no Spaces. No change to the call can fix this.",
        );
      }
      return user;
    },
    input: {
      schema: z
        .object({
          membership: z
            .enum(["all", "member"])
            .optional()
            .describe(
              "member: only the Spaces that the person is a member of. Omitted or all: every Space that they can see.",
            ),
        })
        .strict(),
      toInput: ({ membership }) => ({ membership: membership ?? "all" }),
    },
    output: {
      schema: z
        .object({
          spaces: z.array(
            z
              .object({
                id: z
                  .string()
                  .describe("Pass it as the `space` of updateThread."),
                name: z.string(),
                visibility: z.enum(["public", "private"]),
                member: z
                  .boolean()
                  .describe("The person is a member of the Space."),
                url: z.string().url().optional().describe("Link to the Space."),
              })
              .strict(),
          ),
        })
        .strict(),
      // A private Space's data stays with its members, so its name and ID
      // reach only a Thread in it (`policies/thread-access.md`).
      toOutput: ({ spaces }, context) => ({
        spaces: spaces
          .filter(
            (space) =>
              space.visibility === "public" || space.id === context.spaceId,
          )
          .map((space) => {
            const url = getDashboardSpaceLink(context.app, space.id);
            return {
              id: space.id,
              name: space.name,
              visibility: space.visibility,
              member: space.viewerIsMember,
              ...(url ? { url } : undefined),
            };
          }),
      }),
    },
  },
});
