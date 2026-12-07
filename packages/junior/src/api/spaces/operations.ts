/** Own the Space operations. */
import * as z from "zod";
import { getDashboardSpaceLink } from "@/chat/dashboard-link";
import {
  listSpaceConfiguration,
  readConversationSpace,
} from "@/chat/spaces/configuration";
import { getSpaceRoot } from "@/chat/spaces/root";
import { createSpace, listSpaces, updateSpace } from "@/chat/spaces/store";
import { SPACES_TOOL_SOURCE } from "@/chat/spaces/tool-source";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  setConversationArchive,
  stopArchivedWork,
} from "@/conversations/archive";
import { readConversationRollUps } from "@/conversations/tree-state";
import { throwApiError } from "../http";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
  writeAnnotations,
} from "../operation";
import {
  archiveSpaceBodySchema,
  createSpaceBodySchema,
  SPACE_INSTRUCTIONS_MAX_CHARS,
  SPACE_NAME_MAX_CHARS,
  spaceIdFields,
  spaceListQuerySchema,
  spaceListSchema,
  spaceNameSchema,
  spaceParamsSchema,
  spaceSchema,
  updateSpaceBodySchema,
} from "../schema/space";
import { spaceConfigurationSchema } from "../schema/space-configuration";
import { requireMemberSpace, requireSpace, spaceReport } from "./access";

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
    const trees = await readConversationRollUps(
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
});

/** Create a Space with the viewer as its first member. */
export const createSpaceOperation = defineOperation({
  name: "createSpace",
  description: "Create a space, with you as its first member.",
  input: createSpaceBodySchema,
  output: spaceSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, body, { app }) =>
    spaceReport(
      await createSpace(app, {
        creator: viewer,
        name: body.name,
        instructions: body.instructions ?? null,
        visibility: body.visibility,
      }),
    ),
  api: { method: "POST", path: "/api/spaces", status: 201 },
});

/** Read one Space that the viewer can see. */
export const getSpaceOperation = defineOperation({
  name: "getSpace",
  description: "Read one space that you can see.",
  input: spaceParamsSchema,
  output: spaceSchema,
  annotations: readAnnotations,
  run: async (viewer, { spaceId }, { app }) =>
    spaceReport(await requireSpace(app, viewer.id, spaceId)),
  api: { method: "GET", path: "/api/spaces/:spaceId" },
});

/** Change the name or instructions of a Space that the viewer joined. */
export const updateSpaceOperation = defineOperation({
  name: "updateSpace",
  description:
    "Change the name or instructions of a space that you are a member of.",
  input: updateSpaceBodySchema.safeExtend(spaceIdFields),
  output: spaceSchema,
  annotations: writeAnnotations,
  run: async (viewer, { spaceId, visibility, ...changes }, { app }) => {
    // A Space keeps the visibility it was created with. A different
    // audience needs a new Space.
    if (visibility !== undefined) {
      throwApiError(
        400,
        "A Space's visibility is set when it is created. Create a new Space for a different audience.",
      );
    }
    await requireMemberSpace(app, viewer.id, spaceId);
    await updateSpace(app, spaceId, changes);
    return spaceReport(await requireSpace(app, viewer.id, spaceId));
  },
  api: { method: "PATCH", path: "/api/spaces/:spaceId" },
  mcp: { title: "Update space", scope: "conversations:manage" },
  agent: {
    exposure: "deferred",
    source: SPACES_TOOL_SOURCE,
    approvalMode: "review",
    executionMode: "sequential",
    description:
      "Rename the Space that this conversation is in, or change the instructions that every conversation in it follows, when the person asks for it. The person must be a member. The Space keeps its ID, so its links keep working. Returns the Space after the change.",
    viewer: async (context) => {
      const user = (await context.resolveActorIdentity?.())?.user;
      if (!user) {
        throw new ToolInputError(
          "This person has no linked User, so they cannot change a Space. No change to the call can fix this.",
        );
      }
      return user;
    },
    // The tool changes only this Conversation's Space, so no Space's data
    // reaches a Conversation outside it (`policies/conversation-access.md`).
    input: {
      schema: z
        .object({
          name: spaceNameSchema
            .optional()
            .describe(
              `New name of the Space, up to ${SPACE_NAME_MAX_CHARS} characters. Omit it to keep the name.`,
            ),
          instructions: z
            .string()
            .trim()
            .max(SPACE_INSTRUCTIONS_MAX_CHARS)
            .nullable()
            .optional()
            .describe(
              `New instructions for the Space, up to ${SPACE_INSTRUCTIONS_MAX_CHARS} characters. null or an empty string removes them. Omit it to keep them.`,
            ),
        })
        .strict()
        .refine(
          (input) =>
            input.name !== undefined || input.instructions !== undefined,
          "Change the name or the instructions.",
        ),
      toInput: async (changes, context) => {
        // A move earlier in the Turn can change the Space, so read it now.
        const space = await readConversationSpace(
          context.app,
          context.conversationId,
        );
        if (!space) {
          throw new ToolInputError(
            "This conversation is in no Space. No change to the call can fix this.",
          );
        }
        return { ...changes, spaceId: space.id };
      },
    },
    output: {
      schema: z
        .object({
          id: z.string(),
          name: z.string(),
          instructions: z.string().nullable(),
          url: z.string().url().optional().describe("Link to the Space."),
        })
        .strict(),
      toOutput: ({ id, name, instructions }, context) => {
        const url = getDashboardSpaceLink(context.app, id);
        return { id, name, instructions, ...(url ? { url } : undefined) };
      },
    },
    // A Space is in this organization, so the change shows only to its people.
    guardian: () => ({
      target: { ref: "Space of this Conversation", audience: "internal" },
    }),
  },
});

/**
 * Archive or restore a Space. A Space is its root Conversation, so this
 * archives or restores the root's tree, and an archive stops the tree's
 * running work.
 */
export const archiveSpaceOperation = defineOperation({
  name: "archiveSpace",
  description:
    "Archive or restore a space that you are a member of, with all of its conversations.",
  input: archiveSpaceBodySchema.safeExtend(spaceIdFields),
  output: spaceSchema,
  annotations: writeAnnotations,
  run: async (viewer, { archived, spaceId }, { app, queue }) => {
    const space = await requireMemberSpace(app, viewer.id, spaceId);
    const root = await getSpaceRoot(app, spaceId);
    if (archived !== (space.archivedAt !== null)) {
      // A Space archive applies whatever the root did since the page read
      // it, so it does not check the root's activity.
      await setConversationArchive(
        app,
        archived
          ? {
              applyToChildren: true,
              archived: true,
              conversationId: root.conversationId,
            }
          : {
              applyToChildren: true,
              archived: false,
              conversationId: root.conversationId,
              userId: viewer.id,
            },
      );
    }
    // A retry after a failed stop finds the Space archived, so it stops
    // what is still running.
    if (archived) {
      await stopArchivedWork(app, root.conversationId, queue);
    }
    return spaceReport(await requireSpace(app, viewer.id, spaceId));
  },
  api: { method: "PATCH", path: "/api/spaces/:spaceId/archive" },
});

/**
 * Read a Space's configuration. Anyone who reads the Space reads it.
 * Junior changes it with its `setConfiguration` tool, when a member asks.
 */
export const getSpaceConfigurationOperation = defineOperation({
  name: "getSpaceConfiguration",
  description: "Read the configuration of one space that you can see.",
  input: spaceParamsSchema,
  output: spaceConfigurationSchema,
  annotations: readAnnotations,
  run: async (viewer, { spaceId }, { app }) => {
    await requireSpace(app, viewer.id, spaceId);
    const entries = await listSpaceConfiguration(app, spaceId);
    return {
      entries: entries.map((entry) => ({
        ...entry,
        updatedAt: entry.updatedAt.toISOString(),
      })),
    };
  },
  api: { method: "GET", path: "/api/spaces/:spaceId/configuration" },
});

/** Every Space operation. */
export const spaceOperations: readonly SignedInOperation[] = [
  listSpacesOperation,
  createSpaceOperation,
  getSpaceOperation,
  updateSpaceOperation,
  archiveSpaceOperation,
  getSpaceConfigurationOperation,
];
