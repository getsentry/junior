import * as z from "zod";
import { and, eq, inArray } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorInboxItems, juniorQuestions, juniorUsers } from "@/db/schema";
import { ASK_TOOL_NAMES, inboxItemQuestion } from "@/inbox/request";
import { INBOX_SUBJECT_KINDS } from "@/inbox/subjects";
import {
  normalizeUserInputAnswer,
  USER_INPUT_NOTE,
} from "@/inbox/user-input-request";
import type { ThreadReportEvent } from "@/threads/schema/thread";

export const mcpQuestionSchema = z
  .object({
    itemId: z
      .string()
      .describe("Inbox item id. The dashboard opens it at `/inbox?item=<id>`."),
    title: z.string(),
    text: z
      .string()
      .optional()
      .describe("Text above the fields, such as context for all of them."),
    fields: z.array(
      z
        .object({
          id: z
            .string()
            .describe("Key of this field in the `values` of an answer."),
          label: z.string(),
          question: z.string().optional(),
          options: z
            .array(
              z
                .object({
                  label: z.string(),
                  description: z.string().optional(),
                  recommended: z.boolean().optional(),
                })
                .strict(),
            )
            .optional()
            .describe("Choices. Omitted for a typed answer."),
          multiple: z
            .boolean()
            .optional()
            .describe("True when an answer can pick more than one choice."),
          answers: z
            .array(z.string())
            .optional()
            .describe("The picked choices, or the typed answer."),
        })
        .strict(),
    ),
    note: z
      .string()
      .optional()
      .describe(`The "${USER_INPUT_NOTE.label}" of the answer.`),
    status: z.enum(["open", "answered", "dismissed"]),
    answeredBy: z.string().optional(),
  })
  .strict();

export type McpQuestion = z.output<typeof mcpQuestionSchema>;

export type McpQuestions = ReadonlyMap<string, McpQuestion>;

const executeToolInputSchema = z.object({ tool_name: z.string() });
const askOutputSchema = z.object({
  item: z.object({ id: z.string().min(1) }),
});

const changeKinds = {
  dismissed: "dismissed",
  submitted: "answered",
  taken: "taken",
} as const;

export function questionChangeKind(
  kind: keyof typeof changeKinds,
): (typeof changeKinds)[keyof typeof changeKinds] {
  return changeKinds[kind];
}

function parseOutput(output: unknown): unknown {
  if (typeof output !== "string") return output;
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
}

export function askItemIds(
  data: Extract<ThreadReportEvent["data"], { type: "tool_calls" }>,
): string[] {
  return data.calls.flatMap((call) => {
    if (call.status !== "completed") return [];
    const name =
      call.name === "executeTool"
        ? executeToolInputSchema.safeParse(call.input).data?.tool_name
        : call.name;
    if (!name || !ASK_TOOL_NAMES.has(name)) return [];
    const id = askOutputSchema.safeParse(parseOutput(call.output)).data?.item
      .id;
    return id ? [id] : [];
  });
}

function eventItemIds(event: ThreadReportEvent): string[] {
  const { data } = event;
  if (data.type === "tool_calls") return askItemIds(data);
  if (data.type === "message") {
    return (data.reviewItemChanges ?? []).map((change) => change.reviewItemId);
  }
  return [];
}

export async function readMcpQuestions(
  db: JuniorDatabase,
  threadId: string,
  events: readonly ThreadReportEvent[],
): Promise<McpQuestions> {
  const itemIds = [...new Set(events.flatMap(eventItemIds))];
  if (itemIds.length === 0) return new Map();
  const rows = await db
    .select({
      itemId: juniorInboxItems.id,
      question: juniorQuestions,
      answeredBy: {
        displayName: juniorUsers.displayName,
        email: juniorUsers.primaryEmail,
      },
    })
    .from(juniorInboxItems)
    .innerJoin(
      juniorQuestions,
      eq(juniorQuestions.id, juniorInboxItems.subjectId),
    )
    .leftJoin(juniorUsers, eq(juniorUsers.id, juniorQuestions.answeredByUserId))
    .where(
      and(
        inArray(juniorInboxItems.id, itemIds),
        eq(juniorInboxItems.subjectKind, INBOX_SUBJECT_KINDS.question),
        eq(juniorQuestions.threadId, threadId),
      ),
    );
  return new Map(
    rows.map((row) => [row.itemId, mcpQuestion(row.itemId, row)] as const),
  );
}

function mcpQuestion(
  itemId: string,
  row: {
    question: typeof juniorQuestions.$inferSelect;
    answeredBy: { displayName: string | null; email: string | null } | null;
  },
): McpQuestion {
  const { question } = row;
  const request = inboxItemQuestion(question.request);
  const answer =
    request && question.answer
      ? normalizeUserInputAnswer(request, question.answer)
      : undefined;
  const answeredBy = row.answeredBy?.displayName ?? row.answeredBy?.email;
  const text = request ? request.question : question.body;
  return {
    itemId,
    title: question.title,
    ...(text ? { text } : undefined),
    fields: (request?.fields ?? []).map((field) => {
      const values = answer?.values[field.id];
      return {
        id: field.id,
        label: field.label,
        ...(field.description ? { question: field.description } : undefined),
        ...(field.kind === "text" ? undefined : { options: field.options }),
        ...(field.kind === "multi_choice" ? { multiple: true } : undefined),
        ...(values?.length ? { answers: values } : undefined),
      };
    }),
    ...(answer?.other ? { note: answer.other } : undefined),
    status: question.answer
      ? "answered"
      : question.closedAt
        ? "dismissed"
        : "open",
    ...(answeredBy ? { answeredBy } : undefined),
  };
}
