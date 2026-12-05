/** Own the Automation operations. */
import { HTTPException } from "hono/http-exception";
import * as z from "zod";
import {
  activateViewerAutomationVersion,
  changeViewerAutomationLifecycle,
  createViewerAutomation,
  deleteViewerTask,
  runViewerAutomationNow,
  updateViewerAutomation,
} from "@/chat/automations/edit";
import { AutomationEditError } from "@/chat/automations/edit-rules";
import { automationCreateSchema } from "@/chat/automations/create-schema";
import { decodePageCursor, encodePageCursor } from "@/api/page-cursor";
import { pageInputFields } from "@/api/schema/page";
import { readAutomationExecutions } from "@/chat/automations/execution-stats";
import {
  readViewerAutomationVersions,
  resolveViewerTaskCandidate,
  ViewerTaskNotFoundError,
} from "@/chat/automations/read";
import { automationResultFields } from "@/chat/automations/result";
import { AutomationConflictError } from "@/chat/automations/revision";
import { automationTaskSchema } from "@/chat/automations/task";
import { automationToolViewer } from "@/chat/automations/tool-access";
import { AUTOMATIONS_TOOL_SOURCE } from "@/chat/automations/tool-source";
import type { AutomationViewer } from "@/chat/automations/creator";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { jsonResponse } from "../http";
import { defineOperation } from "../operation";
import {
  automationEditErrorSchema,
  automationEditSchema,
  automationLifecycleSchema,
  automationRunCursorSchema,
  automationRunHistorySchema,
  automationUpdateSchema,
  automationVersionActivateSchema,
  automationVersionListSchema,
  eventTriggerDescriptionSchema,
} from "../schema/automation";

// The route param, which MCP takes as an input field.
const automationIdInput = {
  id: z.string().min(1).describe("Automation id, from searchAutomations."),
};

const writeAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: false,
};

/** Stop a request with an Automation edit error and its field. */
function throwAutomationError(
  status: 400 | 404 | 409,
  body: z.input<typeof automationEditErrorSchema>,
  cause: unknown,
): never {
  throw new HTTPException(status, {
    cause,
    message: body.error,
    res: jsonResponse(automationEditErrorSchema, body, { status }),
  });
}

/**
 * Run one Automation read or change, and turn its expected failures into
 * client errors that the dashboard and MCP clients can repair.
 */
export async function mapAutomationErrors<T>(
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ViewerTaskNotFoundError) {
      throwAutomationError(
        404,
        { error: "Automation was not found.", code: "not_found" },
        error,
      );
    }
    if (error instanceof AutomationConflictError) {
      throwAutomationError(
        409,
        { error: error.message, code: "conflict" },
        error,
      );
    }
    if (error instanceof AutomationEditError) {
      throwAutomationError(
        400,
        {
          error: error.message,
          code: "invalid_edit",
          ...(error.field
            ? { fields: { [error.field]: [error.message] } }
            : undefined),
        },
        error,
      );
    }
    // A rule that the shared create and Destination checks enforce.
    if (error instanceof ToolInputError) {
      throwAutomationError(
        400,
        { error: error.message, code: "invalid_edit" },
        error,
      );
    }
    throw error;
  }
}

/** Create an Automation that delivers to a public Slack channel. */
export const createAutomationOperation = defineOperation({
  name: "createAutomation",
  description:
    "Create a scheduled or event automation that delivers to a public Slack channel, with you as its creator. Each run starts agent work. It returns the saved settings. Sending the same idempotencyKey again returns the same automation.",
  input: automationCreateSchema,
  output: automationEditSchema,
  annotations: writeAnnotations,
  run: (viewer, input, { app }) =>
    mapAutomationErrors(() => createViewerAutomation(app, viewer, input)),
  api: { method: "POST", path: "/api/automations" },
  mcp: { title: "Create automation", scope: "automations:write" },
});

/** Save a partial edit of one Automation. */
export const updateAutomationOperation = defineOperation({
  name: "updateAutomation",
  description:
    "Change the title, task, schedule or event trigger, outcomes, or credential use of an automation that you can manage. Fields that you leave out keep their values. It returns the saved settings and their new revision. It does not start a run.",
  input: automationUpdateSchema.safeExtend(automationIdInput),
  output: automationEditSchema,
  annotations: writeAnnotations,
  run: (viewer, { id, ...update }, { app }) =>
    mapAutomationErrors(() => updateViewerAutomation(app, viewer, id, update)),
  api: { method: "PATCH", path: "/api/automations/:id" },
  mcp: { title: "Update automation", scope: "automations:manage" },
});

/** Pause or resume one Automation. */
export const setAutomationLifecycleOperation = defineOperation({
  name: "setAutomationLifecycle",
  description:
    "Pause an automation so that it stops running, or resume a paused or blocked one. Only the creator can resume an automation that uses their credentials. Resuming does not start a run.",
  input: automationLifecycleSchema.extend(automationIdInput),
  output: automationEditSchema,
  annotations: writeAnnotations,
  run: (viewer, { id, ...input }, { app }) =>
    mapAutomationErrors(() =>
      changeViewerAutomationLifecycle(app, viewer, id, input),
    ),
  api: { method: "POST", path: "/api/automations/:id/lifecycle" },
  mcp: { title: "Pause or resume automation", scope: "automations:manage" },
});

/** Queue one scheduled Automation to run now. */
export const runAutomationNowOperation = defineOperation({
  name: "runAutomationNow",
  description:
    "Queue an active scheduled automation to run as soon as possible, without changing its schedule. Event automations run only when a matching event arrives.",
  input: z.object(automationIdInput).strict(),
  output: automationEditSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, { id }, { app }) =>
    mapAutomationErrors(() => runViewerAutomationNow(app, viewer, id)),
  api: { method: "POST", path: "/api/automations/:id/run" },
  mcp: { title: "Run automation now", scope: "automations:write" },
});

/** Delete one Automation. */
export const deleteAutomationOperation = defineOperation({
  name: "deleteAutomation",
  description:
    "Delete an automation that you can manage. It stops running, and its runs stay in history.",
  input: z.object(automationIdInput).strict(),
  output: z.object({ id: z.string(), deleted: z.literal(true) }).strict(),
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: async (viewer, { id }, { app }) => {
    await mapAutomationErrors(() => deleteViewerTask(app, viewer, id));
    return { id, deleted: true as const };
  },
  api: { method: "DELETE", path: "/api/automations/:id" },
  mcp: { title: "Delete automation", scope: "automations:manage" },
});

/** List a page of the runs of one Automation. */
export const listAutomationRunsOperation = defineOperation({
  name: "listAutomationRuns",
  description:
    "List the runs of an automation, newest first, with the status, error, and conversation of each run. Pass a conversationId to getConversation to read what the run did.",
  input: z
    .object({
      ...automationIdInput,
      ...pageInputFields({ default: 25, max: 100 }),
    })
    .strict(),
  output: automationRunHistorySchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    readOnlyHint: true,
  },
  run: (viewer, { id, cursor, limit }, { app }) =>
    mapAutomationErrors(async () => {
      if (!(await resolveViewerTaskCandidate(app, viewer, id))) {
        throw new ViewerTaskNotFoundError();
      }
      const runs = await readAutomationExecutions(app, {
        automationId: id,
        limit: limit + 1,
        before: cursor
          ? decodePageCursor(
              automationRunCursorSchema,
              cursor,
              "Invalid automation run cursor.",
            )
          : undefined,
      });
      const page = runs.slice(0, limit);
      const last = page.at(-1);
      return {
        runs: page,
        nextCursor:
          runs.length > limit && last
            ? encodePageCursor(automationRunCursorSchema, {
                executedAtMs: Date.parse(last.executedAt),
                executionId: last.executionId,
              })
            : undefined,
      };
    }),
  api: { method: "GET", path: "/api/automations/:id/runs" },
  mcp: { title: "List automation runs", scope: "automations:read" },
});

// One saved version as the agent reads it.
const agentVersionSchema = z
  .object({
    version: z.number().int().positive(),
    created_at: z.string(),
    edited_by: z
      .object({ name: z.string().nullable(), username: z.string().nullable() })
      .nullable()
      .describe("Who saved this version. Null when nobody is recorded."),
    current: z
      .boolean()
      .describe("True for the newest version that matches the settings now"),
    title: z.string().nullable(),
    task: automationTaskSchema,
    schedule: z.string().optional().describe("Schedule of a scheduled version"),
    timezone: z.string().optional(),
    trigger: eventTriggerDescriptionSchema
      .optional()
      .describe("Trigger of an event version"),
    credential_mode: z.enum(["system", "creator"]),
    outcomes: z.array(
      z.object({
        action: z.string(),
        destination: z.object({
          channel: z.string(),
          thread: z.string().nullable(),
        }),
      }),
    ),
  })
  .strict();

/** List the saved versions of one Automation. */
export const listAutomationVersionsOperation = defineOperation({
  name: "listAutomationVersions",
  description:
    "List the saved versions of an automation, newest first, with the version that matches its current settings.",
  input: z.object(automationIdInput).strict(),
  output: automationVersionListSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    readOnlyHint: true,
  },
  run: (viewer: AutomationViewer, { id }, { app }) =>
    mapAutomationErrors(() => readViewerAutomationVersions(app, viewer, id)),
  api: { method: "GET", path: "/api/automations/:id/versions" },
  mcp: { title: "List automation versions", scope: "automations:read" },
  agent: {
    exposure: "deferred",
    source: AUTOMATIONS_TOOL_SOURCE,
    description:
      "Return the saved versions of one scheduled or event automation, newest first, with what each version ran and which one matches its settings now. Each edit that changes the settings saves a version.",
    viewer: automationToolViewer,
    input: {
      schema: z
        .object({
          automation_id: z
            .string()
            .min(1)
            .describe(
              "ID of the automation, from searchAutomations or its dashboard URL.",
            ),
        })
        .strict(),
      toInput: ({ automation_id }) => ({ id: automation_id }),
    },
    output: {
      schema: z
        .object({
          versions: z.array(agentVersionSchema),
          truncated: z.boolean(),
        })
        .strict(),
      toOutput: (listed) => ({
        versions: listed.versions.map((saved) => {
          const { definition } = saved;
          const { credential_mode, outcomes } = automationResultFields(
            { ...definition, createdBy: {} },
            false,
          );
          return {
            version: saved.version,
            created_at: saved.createdAt,
            edited_by: saved.editedBy
              ? {
                  name: saved.editedBy.fullName ?? null,
                  username: saved.editedBy.userName ?? null,
                }
              : null,
            current: saved.version === listed.activeVersion,
            title: definition.title,
            task: definition.task,
            ...(saved.kind === "scheduled"
              ? {
                  schedule: saved.definition.schedule.description,
                  timezone: saved.definition.schedule.timezone,
                }
              : { trigger: saved.trigger }),
            credential_mode,
            outcomes,
          };
        }),
        truncated: listed.truncated,
      }),
    },
  },
});

/** Make a saved version the current settings again. */
export const activateAutomationVersionOperation = defineOperation({
  name: "activateAutomationVersion",
  description:
    "Make a saved version of an automation its current settings again. This saves a new version, so history stays. A version that delivers to another destination cannot be restored.",
  input: automationVersionActivateSchema.extend({
    ...automationIdInput,
    version: z.coerce
      .number()
      .int()
      .positive()
      .describe("Version number, from listAutomationVersions."),
  }),
  output: automationEditSchema,
  annotations: writeAnnotations,
  run: (viewer, { id, ...input }, { app }) =>
    mapAutomationErrors(() =>
      activateViewerAutomationVersion(app, viewer, id, input),
    ),
  api: {
    method: "POST",
    path: "/api/automations/:id/versions/:version/activate",
  },
  mcp: { title: "Restore automation version", scope: "automations:manage" },
});

/** Every Automation operation that MCP serves. */
export const automationOperations = [
  createAutomationOperation,
  updateAutomationOperation,
  setAutomationLifecycleOperation,
  runAutomationNowOperation,
  deleteAutomationOperation,
  listAutomationRunsOperation,
  listAutomationVersionsOperation,
  activateAutomationVersionOperation,
];
