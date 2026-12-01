import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import * as z from "zod";
import { publishAgentUpdate } from "@/chat/conversations/watch-events";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import { deliverInboxItemChange } from "@/chat/inbox-items/changes";
import { askQuestionId } from "@/chat/inbox-items/request";
import {
  questionSubject,
  readInboxItemAgentScope,
  requireInboxItemAssignees,
  requireInboxItemLinks,
  type InboxItemAgentScope,
} from "@/chat/inbox-items/access";
import {
  activeParticipantUserIds,
  automationCreatorUserId,
  resolveAssignees,
  type ResolvedAssignees,
} from "@/chat/inbox-items/assignees";
import {
  getOpenInboxItemBySubject,
  insertInboxItem,
  type InboxItem,
  type InboxItemVisibility,
} from "@/chat/inbox-items/store";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  assigneesSchema,
  itemResult,
  inboxItemDelivery,
  questionContent,
  questionsSchema,
  type InboxItemToolContext,
  type InboxItemToolServices,
} from "@/chat/inbox-items/tool-support";

// Unlike Claude Code's AskUserQuestion, the call returns before the person
// answers, so the result says that no answer exists yet. A model that reads
// a finished call as an answer invents one.
const ASKED_NEXT_STEP = `The questions were sent. There is no answer yet. The answer arrives in a later Turn as a \`<question-answer>\` with the id of this call; a dismiss comes as a note. Do not guess the answer. If your next step needs it, end the Turn now with \`${NO_REPLY_TOOL_NAME}\` and no text: the card is your reply. Otherwise, finish the work that does not need it, then end the Turn.`;

/**
 * Pick the assignees when the agent names none: the Actor's User, else the
 * Automation's creator, else the Conversation's active Participants. A Slack
 * Actor without a Junior User gets no assignees, so the agent can still ask
 * and any person in the thread can answer on the card.
 */
async function defaultAssignees(
  app: Pick<AppContext, "sql">,
  scope: InboxItemAgentScope,
  conversationId: string,
): Promise<ResolvedAssignees> {
  const userId =
    scope.user?.id ??
    (scope.reader.automationId
      ? await automationCreatorUserId(app.sql.db(), scope.reader.automationId)
      : undefined);
  if (userId) return { everyone: false, userIds: [userId] };
  if (scope.actorIsPerson) return { everyone: false, userIds: [] };
  const participants = await activeParticipantUserIds(
    app.sql.db(),
    conversationId,
  );
  return {
    everyone: false,
    userIds: participants.filter((id) => id !== scope.appUserId),
  };
}

export const askUserQuestionToolDefinition = zodToolDefinition({
  description:
    "Ask a person questions with choices. Use it only when you are blocked on a decision that is theirs, or on input only they have, that the request, the context, and sensible defaults do not settle. Otherwise pick the obvious option, say which in your reply, and go on. Do not use it to report a result, an error, or a refused action: say that in your reply. The questions go in their Inbox and show as a card in Slack. They answer in a later Turn. Returns the Inbox item and what to do until the answer comes.",
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: false,
  },
  inputSchema: z
    .object({
      questions: questionsSchema,
      assignees: assigneesSchema
        .nullable()
        .optional()
        .describe(
          "Who is asked. Omit for the person in this Turn, else the Automation creator in an Automation run, else the people still subscribed to the Conversation.",
        ),
    })
    .strict(),
  outputSchema: juniorToolOutputSchema,
});

/** Create the tool that asks a person questions in a new Inbox item. */
export function createAskUserQuestionTool(
  context: InboxItemToolContext,
  services: InboxItemToolServices,
) {
  return zodTool({
    ...askUserQuestionToolDefinition,
    execute: async (input, options) => {
      const content = questionContent(input.questions);
      const db = context.app.sql.db();
      const scope = await readInboxItemAgentScope(context.app, context);
      // Each call asks a new question. A retry of the same tool call keeps
      // the same question id, so it cannot add a second item.
      // Its answer names the call, so a call without an id gets none.
      const subject = questionSubject(
        options.toolCallId
          ? askQuestionId(context.conversationId, options.toolCallId)
          : `question:${randomUUID()}`,
      );
      // The item is as private as the Conversation that asks it.
      const visibility: InboxItemVisibility = scope.inPrivateConversation
        ? "private"
        : "public";
      const conversationIds = [context.conversationId];
      await requireInboxItemLinks(context.app, {
        allowedIds: new Set(conversationIds),
        conversationIds,
        scope,
        tenant: scope.tenant,
        visibility,
      });
      const assignees = input.assignees
        ? await resolveAssignees(
            context.app,
            db,
            input.assignees,
            scope.tenant,
            services.findMentionedUserId,
          )
        : await defaultAssignees(context.app, scope, context.conversationId);
      // Only an assignee gets the item in their Inbox count. A Turn
      // without a person, such as one that an app asked for, has nobody to
      // show it to, so it needs an assignee.
      if (
        !assignees.everyone &&
        assignees.userIds.length === 0 &&
        !scope.actorIsPerson
      ) {
        throw new ToolInputError(
          "Only people answer questions, and this one would have none: this Turn has no person, and no default assignee has a User. Set `assignees` to the person who should answer, or reply in text.",
        );
      }
      await requireInboxItemAssignees(context.app, {
        assignees,
        automationId: scope.reader.automationId,
        conversationIds,
        scope,
        visibility,
      });
      // A Turn replays a call that committed before its result was saved.
      // Its question already has the item, so the replay goes on with it.
      const item =
        (await insertInboxItem(context.app, db, {
          assignedToEveryone: assignees.everyone,
          assigneeUserIds: assignees.userIds,
          body: content.body,
          conversationIds,
          kind: "action",
          subject,
          title: content.title,
          request: content.request,
          owner: { id: context.conversationId, kind: "conversation" },
          ...(context.turnId ? { addedByTurnId: context.turnId } : undefined),
          nowMs: Date.now(),
        })) ?? (await getOpenInboxItemBySubject(db, subject));
      if (!item) {
        throw new ToolInputError(
          "This tool call already asked its question. To change it, update its Inbox item by its id.",
        );
      }
      await deliverInboxItemChange(context.app, {
        delivery: inboxItemDelivery(services),
        item,
        nowMs: Date.now(),
      });
      await publishWaiting(context.app, services, context.conversationId, item);
      return {
        awaits_answer: true as const,
        item: itemResult(item),
        next_step: ASKED_NEXT_STEP,
      };
    },
  });
}

/**
 * Report that the Conversation that asked waits on a person. The Event key
 * is the item, so it reports each item once.
 */
async function publishWaiting(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  services: InboxItemToolServices,
  conversationId: string,
  item: Pick<InboxItem, "body" | "id">,
): Promise<void> {
  await publishAgentUpdate(
    app,
    conversationId,
    { type: "waiting", inboxItemId: item.id },
    {
      queue: services.queue(),
      update: async () => ({
        status: "waiting",
        text: item.body,
      }),
    },
  );
}
