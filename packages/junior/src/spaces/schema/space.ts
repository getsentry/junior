import * as z from "zod";
import { threadReportStatusSchema } from "@/threads/schema/status";

export const SPACE_NAME_MAX_CHARS = 80;
export const SPACE_INSTRUCTIONS_MAX_CHARS = 2000;

export const spaceNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(SPACE_NAME_MAX_CHARS);
const spaceInstructionsSchema = z
  .string()
  .trim()
  .max(SPACE_INSTRUCTIONS_MAX_CHARS)
  .transform((value) => value || null)
  .nullable();

export const spaceVisibilitySchema = z.enum(["public", "private"]);

export const spaceKindSchema = z.enum(["thread", "lead"]);

export const spaceIdFields = {
  spaceId: z.string().uuid().describe("ID of the Space."),
};

export const spaceParamsSchema = z.object(spaceIdFields).strict();

export const spaceListQuerySchema = z
  .object({
    membership: z.enum(["member", "all"]).default("member"),
    archived: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
  })
  .strict();

export const createSpaceBodySchema = z
  .object({
    name: spaceNameSchema,
    instructions: spaceInstructionsSchema.optional(),
    visibility: spaceVisibilitySchema.default("public"),
    kind: spaceKindSchema
      .default("thread")
      .describe(
        "Kind of the Space's root. `thread`, the default, does the work there. `lead` is experimental: it hands each piece of work to its own Thread and checks the result. It cannot change later.",
      ),
  })
  .strict();

export const updateSpaceBodySchema = z
  .object({
    name: spaceNameSchema
      .optional()
      .describe("New name of the Space. Omit it to keep the name."),
    instructions: spaceInstructionsSchema
      .optional()
      .describe(
        "New instructions for the Space. null or an empty string removes them. Omit it to keep them.",
      ),
    visibility: spaceVisibilitySchema
      .optional()
      .describe(
        "Not changeable: a Space keeps the visibility it was created with.",
      ),
  })
  .strict()
  .refine(
    (body) =>
      body.name !== undefined ||
      body.instructions !== undefined ||
      body.visibility !== undefined,
    "Change the name or the instructions.",
  );

export const archiveSpaceBodySchema = z
  .object({ archived: z.boolean() })
  .strict();

export const spaceRefSchema = z
  .object({ id: z.string().uuid(), name: z.string().min(1) })
  .strict();

export const spaceSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1),
    instructions: z.string().nullable(),
    visibility: spaceVisibilitySchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    archivedAt: z.iso.datetime().nullable(),
    memberCount: z.number().int().nonnegative(),
    viewerIsMember: z.boolean(),
    rootThreadId: z.string().min(1),
    treeState: threadReportStatusSchema.optional(),
  })
  .strict();

export const spaceListSchema = z
  .object({ spaces: z.array(spaceSchema) })
  .strict();

export type SpaceVisibilityReport = z.infer<typeof spaceVisibilitySchema>;
export type SpaceKind = z.infer<typeof spaceKindSchema>;
export type SpaceRefReport = z.infer<typeof spaceRefSchema>;
export type SpaceReport = z.infer<typeof spaceSchema>;
export type SpaceListReport = z.infer<typeof spaceListSchema>;
