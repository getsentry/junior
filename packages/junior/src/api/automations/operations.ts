/** Own the Automation operations. */
import { HTTPException } from "hono/http-exception";
import * as z from "zod";
import {
  activateViewerAutomationVersion,
  changeViewerAutomationLifecycle,
  createViewerAutomation,
  deleteViewerTask,
  readViewerAutomationEdit,
  runViewerAutomationNow,
  updateViewerAutomation,
} from "@/chat/automations/edit";
import {
  previewAutomationSchedule,
  readAutomationEventCatalog,
} from "@/chat/automations/editor";
import { AutomationEditError } from "@/chat/automations/edit-rules";
import { automationCreateSchema } from "@/chat/automations/create-schema";
import { decodePageCursor, encodePageCursor } from "@/api/page-cursor";
import { pageInputFields } from "@/api/schema/page";
import { readAutomationExecutions } from "@/chat/automations/execution-stats";
import {
  readTaskCandidates,
  readViewerAutomationExecutions,
  readViewerAutomationRuns,
  readViewerAutomationSummary,
  readViewerAutomations,
  readViewerAutomationVersions,
  resolveViewerTaskCandidate,
  ViewerTaskNotFoundError,
} from "@/chat/automations/read";
import { automationResultFields } from "@/chat/automations/result";
import {
  AutomationConflictError,
  automationRevision,
} from "@/chat/automations/revision";
import { automationTaskSchema } from "@/chat/automations/task";
import {
  agentAutomationQuery,
  automationSearchInputSchema,
  automationToolContext,
  automationToolViewer,
  requireToolAutomation,
  requireToolCaller,
} from "@/chat/automations/tool-access";
import { storedAutomationDeliveryTarget } from "@/chat/automations/tool-destination";
import {
  automationSearchResultSchema,
  automationToolResult,
  automationToolResultSchema,
  compactAutomation,
} from "@/chat/automations/tool-support";
import { AUTOMATIONS_TOOL_SOURCE } from "@/chat/automations/tool-source";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import type { Viewer } from "@/api/viewer";
import { removedCardSchema } from "@/chat/conversations/cards";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { jsonResponse, throwApiError } from "../http";
import { mcpAutomation, mcpAutomationSchema } from "../mcp/automation";
import { attachAutomationMentions } from "./mentions";
import { defineOperation, type SignedInOperation } from "../operation";
import {
  automationEditErrorSchema,
  automationEditSchema,
  automationEventCatalogSchema,
  automationExecutionListSchema,
  automationRunListSchema,
  automationScheduleIntentSchema,
  automationSchedulePreviewSchema,
  automationSummarySchema,
  automationLifecycleSchema,
  automationListPageSchema,
  automationListQuerySchema,
  automationRunCursorSchema,
  automationRunHistorySchema,
  automationUpdateSchema,
  automationVersionActivateSchema,
  automationVersionListSchema,
  eventTriggerDescriptionSchema,
} from "../schema/automation";

/** Position after the last row of a `sort=activity` page. */
const automationListCursorSchema = z
  .object({
    activityAtMs: z.number().int().nonnegative(),
    id: z.string().min(1),
  })
  .strict();

// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- `shape` is the Zod object API.
const listQuery = automationListQuerySchema.shape;

// The route param, which MCP takes as an input field.
const automationIdInput = {
  id: z.string().min(1).describe("Automation id, from searchAutomations."),
};

// The agent tools name the Automation `automation_id`.
function agentAutomationInput(description: string) {
  return {
    schema: z
      .object({ automation_id: z.string().min(1).describe(description) })
      .strict(),
    toInput: ({ automation_id }: { automation_id: string }) => ({
      id: automation_id,
    }),
  };
}

// Every agent Automation tool is deferred and acts as the Turn's caller.
const agentAutomationRead = {
  exposure: "deferred" as const,
  source: AUTOMATIONS_TOOL_SOURCE,
  viewer: automationToolViewer,
};

// The agent tools that change an Automation go through Guardian one at a time.
const agentAutomationWrite = {
  ...agentAutomationRead,
  approvalMode: "review" as const,
  executionMode: "sequential" as const,
};

const readAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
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
  run: (viewer: Viewer, { id }, { app }) =>
    mapAutomationErrors(() => runViewerAutomationNow(app, viewer, id)),
  api: { method: "POST", path: "/api/automations/:id/run" },
  mcp: { title: "Run automation now", scope: "automations:write" },
  agent: {
    ...agentAutomationWrite,
    description:
      "Queue an existing active scheduled automation to run as soon as possible, without changing its schedule. Use when the user asks to run it now. Anyone who can manage the automation can run it. When it uses its creator's credentials, only the creator can run it now. Event automations run only when a matching event arrives, so they cannot run now.",
    input: agentAutomationInput(
      "ID of the active scheduled automation to run now, from searchAutomations or its dashboard URL.",
    ),
    output: {
      schema: z
        .object({
          automation: z
            .object({
              id: z.string(),
              title: z.string().nullable(),
              status: z.string(),
            })
            .strict(),
        })
        .strict(),
      toOutput: ({ id, title, status }) => ({
        automation: { id, title, status },
      }),
    },
    // A run delivers where the stored Automation says. One that the caller
    // cannot reach gets no facts, and the call itself fails.
    guardian: async ({ automation_id }, context) => {
      const current = await requireToolCaller(automationToolContext(context))
        .then((caller) =>
          requireToolAutomation(context.app, caller, automation_id),
        )
        .catch((error: unknown) => {
          if (error instanceof ToolInputError) return undefined;
          throw error;
        });
      return current?.kind === "scheduled"
        ? {
            target: await storedAutomationDeliveryTarget(
              context.app,
              current.task,
            ),
          }
        : undefined;
    },
  },
});

/** Delete one Automation. */
export const deleteAutomationOperation = defineOperation({
  name: "deleteAutomation",
  description:
    "Delete an automation that you can manage. It stops running, and its runs stay in history.",
  input: z.object(automationIdInput).strict(),
  output: z.object({ id: z.string(), deleted: z.literal(true) }).strict(),
  annotations: { ...writeAnnotations, destructiveHint: true },
  run: async (viewer: Viewer, { id }, { app }) => {
    await mapAutomationErrors(() => deleteViewerTask(app, viewer, id));
    return { id, deleted: true as const };
  },
  api: { method: "DELETE", path: "/api/automations/:id" },
  mcp: { title: "Delete automation", scope: "automations:manage" },
  agent: {
    ...agentAutomationWrite,
    description:
      "Delete one scheduled or event automation. Anyone in the workspace can delete an automation in a public channel. Automations in private channels and DMs can be deleted from there or by their creator.",
    input: agentAutomationInput(
      "ID of the automation to delete, from searchAutomations or its dashboard URL.",
    ),
    output: {
      schema: z
        .object({
          automation_id: z.string(),
          deleted: z.literal(true),
          removedCards: z.array(removedCardSchema),
        })
        .strict(),
      // Linked work keeps the Automation. The reply shows no card for it,
      // because no card shows that the Automation is deleted.
      toOutput: ({ id }) => ({
        automation_id: id,
        deleted: true as const,
        removedCards: [{ plugin: "junior", key: id }],
      }),
    },
    // Only people in this organization see an Automation.
    guardian: ({ automation_id }) => ({
      target: { ref: `Automation ${automation_id}`, audience: "internal" },
    }),
  },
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
  annotations: readAnnotations,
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
  annotations: readAnnotations,
  run: (viewer: Viewer, { id }, { app }) =>
    mapAutomationErrors(() => readViewerAutomationVersions(app, viewer, id)),
  api: { method: "GET", path: "/api/automations/:id/versions" },
  mcp: { title: "List automation versions", scope: "automations:read" },
  agent: {
    ...agentAutomationRead,
    description:
      "Return the saved versions of one scheduled or event automation, newest first, with what each version ran and which one matches its settings now. Each edit that changes the settings saves a version.",
    input: agentAutomationInput(
      "ID of the automation, from searchAutomations or its dashboard URL.",
    ),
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
  run: (viewer: Viewer, { id, ...input }, { app }) =>
    mapAutomationErrors(() =>
      activateViewerAutomationVersion(app, viewer, id, input),
    ),
  api: {
    method: "POST",
    path: "/api/automations/:id/versions/:version/activate",
  },
  mcp: { title: "Restore automation version", scope: "automations:manage" },
  agent: {
    ...agentAutomationWrite,
    description:
      "Restore a saved version of a scheduled or event automation, so its settings match that version again. This saves a new version, so the history stays. A version that delivers to another destination, or a one-time schedule, cannot be restored. A non-creator who restores a version switches it to system credentials.",
    input: {
      schema: z
        .object({
          automation_id: z
            .string()
            .min(1)
            .describe(
              "ID of the automation, from searchAutomations or its dashboard URL.",
            ),
          version: z
            .number()
            .int()
            .positive()
            .describe(
              "Version number to restore, from listAutomationVersions.",
            ),
        })
        .strict(),
      // The agent restores over whatever version is current now.
      toInput: async ({ automation_id, version }, { app }, viewer) => {
        const current = await requireToolAutomation(
          app,
          { viewer },
          automation_id,
        );
        return {
          id: automation_id,
          version,
          revision: automationRevision(current.task),
        };
      },
    },
    output: {
      schema: automationToolResultSchema,
      // The reply shows the changed Automation as a card.
      toOutput: async ({ id }, { app, conversationId }, viewer) =>
        automationToolResult(
          app,
          conversationId,
          await requireToolAutomation(app, { viewer }, id),
          buildEventCatalog(app),
          "changed",
        ),
    },
    // Only people in this organization see an Automation.
    guardian: ({ automation_id }) => ({
      target: { ref: `Automation ${automation_id}`, audience: "internal" },
    }),
  },
});

/** Search the Automations that the viewer can see. */
export const searchAutomationsOperation = defineOperation({
  name: "searchAutomations",
  description:
    "Search the automations that you can see, newest first. An automation is a saved instruction or skill that runs on a schedule or on events.",
  input: automationListQuerySchema,
  output: automationListPageSchema,
  annotations: readAnnotations,
  run: async (viewer: Viewer, query, { app }) => {
    if (query.cursor && query.sort !== "activity") {
      throwApiError(400, "A cursor pages only sort=activity.");
    }
    const after = query.cursor
      ? decodePageCursor(
          automationListCursorSchema,
          query.cursor,
          "Invalid Automation list cursor.",
        )
      : undefined;
    const { next, ...list } = await readViewerAutomations(
      app,
      viewer,
      query,
      after,
    );
    return {
      ...list,
      automations: await attachAutomationMentions(
        app,
        app.sql,
        list.automations,
      ),
      ...(next
        ? { nextCursor: encodePageCursor(automationListCursorSchema, next) }
        : undefined),
    };
  },
  api: { method: "GET", path: "/api/automations" },
  mcp: {
    title: "Search automations",
    scope: "automations:read",
    input: {
      schema: z
        .object({
          q: listQuery.q.describe(
            "Text to search for in titles, instructions, and skill names.",
          ),
          scope: z
            .enum(["all", "mine", "public", "attention"])
            .default("all")
            .describe(
              "`mine` lists the ones you created. `public` lists the ones in public channels. `attention` lists the ones that are blocked, cannot run, or had a problem in their last run.",
            ),
          type: listQuery.type.describe(
            "`scheduled` lists the ones with a schedule, `event` the ones that run on events.",
          ),
          state: listQuery.state.describe(
            "`active`, `blocked`, `paused`, or `completed` lists the ones in that state. `unavailable` lists event automations whose trigger a plugin no longer supports.",
          ),
          destination: listQuery.destination.describe(
            "Only automations that deliver to this destination, by the destinationId of a result.",
          ),
          skill: listQuery.skill.describe(
            "Only automations that run this skill, by exact name.",
          ),
          page: listQuery.page.describe("Page number, from 1."),
        })
        .strict(),
      toInput: (input) => input,
    },
    output: {
      schema: z
        .object({
          automations: z.array(mcpAutomationSchema),
          total: z.number().int().describe("Matches across every page."),
        })
        .strict(),
      toOutput: ({ automations, total }, { app }) => ({
        automations: automations.map((automation) =>
          mcpAutomation(app, automation),
        ),
        total: total ?? automations.length,
      }),
    },
  },
  agent: {
    ...agentAutomationRead,
    description:
      "List and search scheduled and event automations. It finds the requester's automations, automations in public channels, and automations that deliver to this conversation. Each result says whether the requester is the creator (is_creator); only the creator can change its credential use. For an event automation, warn when trigger.available is false and explain trigger.problems: the automation stays stored, but a plugin no longer supports its resource type, an event, or a filter. Update the trigger to fix it.",
    input: {
      schema: automationSearchInputSchema,
      toInput: (input, context) =>
        agentAutomationQuery(automationToolContext(context), input),
    },
    output: {
      schema: automationSearchResultSchema,
      // The agent result reads each stored Automation for its compact form.
      toOutput: async ({ automations, total }, { app }, viewer) => {
        const catalog = buildEventCatalog(app);
        const candidates = await readTaskCandidates(
          app,
          viewer,
          automations.map((automation) => automation.id),
        );
        return {
          automations: candidates.map((candidate) =>
            compactAutomation(app, candidate, catalog),
          ),
          truncated: (total ?? 0) > automations.length,
        };
      },
    },
  },
});

/** List the Event types that can start an Automation. */
export const getAutomationEventCatalogOperation = defineOperation({
  name: "getAutomationEventCatalog",
  description:
    "List the event types that can start an automation, one entry for each namespace, with the reach of each event.",
  input: z.object({}),
  output: automationEventCatalogSchema,
  annotations: readAnnotations,
  run: async (_viewer, _input, services) => ({
    namespaces: readAutomationEventCatalog(services.app),
  }),
  api: { method: "GET", path: "/api/automations/event-catalog" },
});

/** List the newest runs of every Automation that the viewer can see. */
export const listRecentAutomationRunsOperation = defineOperation({
  name: "listRecentAutomationRuns",
  description:
    "List the newest runs of the automations that you can see and of the deleted automations that you owned.",
  input: z.object({}),
  output: automationRunListSchema,
  annotations: readAnnotations,
  run: (viewer, _input, services) =>
    readViewerAutomationRuns(services.app, viewer),
  api: { method: "GET", path: "/api/automations/runs" },
});

/** Read one Automation. */
export const getAutomationOperation = defineOperation({
  name: "getAutomation",
  description: "Read one automation that you can see.",
  input: z.object(automationIdInput),
  output: automationSummarySchema,
  annotations: readAnnotations,
  run: async (viewer, { id }, services) => {
    const automation = await readViewerAutomationSummary(
      services.app,
      viewer,
      id,
    );
    if (!automation) throwApiError(404, "Automation was not found.");
    const [withMentions] = await attachAutomationMentions(
      services.app,
      services.app.sql,
      [automation],
    );
    return withMentions!;
  },
  api: { method: "GET", path: "/api/automations/:id" },
});

/** Read the exact editable values of one Automation. */
export const getAutomationEditOperation = defineOperation({
  name: "getAutomationEdit",
  description: "Read the editable values of one automation that you can see.",
  input: z.object(automationIdInput),
  output: automationEditSchema,
  annotations: readAnnotations,
  run: (viewer, { id }, services) =>
    mapAutomationErrors(() =>
      readViewerAutomationEdit(services.app, viewer, id),
    ),
  api: { method: "GET", path: "/api/automations/:id/edit" },
});

/** Preview a schedule draft of one Automation without saving it. */
export const previewAutomationScheduleOperation = defineOperation({
  name: "previewAutomationSchedule",
  description:
    "Preview a schedule for one automation that you can see, with its next run, without saving it.",
  input: z
    .object({ ...automationIdInput, schedule: automationScheduleIntentSchema })
    .strict(),
  output: automationSchedulePreviewSchema,
  annotations: readAnnotations,
  run: (viewer, { id, schedule }, services) =>
    mapAutomationErrors(() =>
      previewAutomationSchedule(services.app, viewer, id, schedule),
    ),
  api: { method: "POST", path: "/api/automations/:id/preview" },
});

/** Read the newest finished executions of one Automation. */
export const listAutomationExecutionsOperation = defineOperation({
  name: "listAutomationExecutions",
  description:
    "Read the newest finished executions of one automation that you can see, by day.",
  input: z.object(automationIdInput),
  output: automationExecutionListSchema,
  annotations: readAnnotations,
  run: (viewer, { id }, services) =>
    mapAutomationErrors(() =>
      readViewerAutomationExecutions(services.app, viewer, id),
    ),
  api: { method: "GET", path: "/api/automations/:id/executions" },
});

/** Every Automation operation. Static routes come before `/:id` routes. */
export const automationOperations: readonly SignedInOperation[] = [
  searchAutomationsOperation,
  createAutomationOperation,
  getAutomationEventCatalogOperation,
  listRecentAutomationRunsOperation,
  getAutomationOperation,
  getAutomationEditOperation,
  previewAutomationScheduleOperation,
  listAutomationExecutionsOperation,
  updateAutomationOperation,
  setAutomationLifecycleOperation,
  runAutomationNowOperation,
  deleteAutomationOperation,
  listAutomationRunsOperation,
  listAutomationVersionsOperation,
  activateAutomationVersionOperation,
];
