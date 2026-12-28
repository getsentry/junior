import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { randomUUID } from "node:crypto";
import * as z from "zod";
import { publishAgentUpdate } from "@/chat/child-agents/publish-agent-update";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import { deliverInboxItemChange } from "@/inbox/changes";
import { askQuestionId } from "@/questions/request";
import { questionSubject } from "@/inbox-items/access";
import {
  readInboxItemAgentScope,
  requireInboxItemLinks,
  type InboxItemAgentScope,
} from "@/inbox/agent-scope";
import {
  activeParticipantUserIds,
  automationCreatorUserId,
} from "@/inbox/assignees";
import {
  getOpenInboxItemBySubject,
  insertInboxItem,
  type InboxItem,
  type InboxItemVisibility,
} from "@/inbox-items/store";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  itemResult,
  inboxItemDelivery,
  questionContent,
  questionsSchema,
  type InboxItemToolContext,
  type InboxItemToolServices,
} from "@/inbox/tool-support";

const ASKED_NEXT_STEP = `The questions were sent. There is no answer yet. The answer arrives in a later Turn as a \`<question-answer>\` with the id of this call; a dismiss comes as a note. Do not guess the answer. If your next step needs it, end the Turn now with \`${NO_REPLY_TOOL_NAME}\` and no text: the card is your reply. Otherwise, finish the work that does not need it, then end the Turn.`;

async function defaultAssignees(
  app: Pick<BaseContext, "sql">,
  scope: InboxItemAgentScope,
  threadId: string,
): Promise<string[]> {
  const userId =
    scope.user?.id ??
    (scope.reader.automationId
      ? await automationCreatorUserId(app.sql.db(), scope.reader.automationId)
      : undefined);
  if (userId) return [userId];
  if (scope.actorIsPerson) return [];
  const participants = await activeParticipantUserIds(app.sql.db(), threadId);
  return participants.filter((id) => id !== scope.appUserId);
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
    })
    .strict(),
  outputSchema: juniorToolOutputSchema,
});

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
      const subject = questionSubject(
        options.toolCallId
          ? askQuestionId(context.threadId, options.toolCallId)
          : `question:${randomUUID()}`,
      );
      const visibility: InboxItemVisibility = scope.inPrivateConversation
        ? "private"
        : "public";
      const threadIds = [context.threadId];
      await requireInboxItemLinks(context.app, {
        allowedIds: new Set(threadIds),
        threadIds,
        scope,
        tenant: scope.tenant,
        visibility,
      });
      const assignees = await defaultAssignees(
        context.app,
        scope,
        context.threadId,
      );
      if (assignees.length === 0 && !scope.actorIsPerson) {
        throw new ToolInputError(
          "Only people answer questions, and this Turn has nobody to ask: it has no person, and no Automation creator or Participant has a User. Reply in text instead.",
        );
      }
      const item =
        (await insertInboxItem(context.app, db, {
          assignedToEveryone: false,
          assigneeUserIds: assignees,
          body: content.body,
          threadIds,
          kind: "action",
          subject,
          title: content.title,
          request: content.request,
          owner: { id: context.threadId, kind: "conversation" },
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
      await publishWaiting(context.app, context.threadId, item);
      return {
        awaits_answer: true as const,
        item: itemResult(context.app, item),
        next_step: ASKED_NEXT_STEP,
      };
    },
  });
}

async function publishWaiting(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  threadId: string,
  item: Pick<InboxItem, "body" | "id">,
): Promise<void> {
  await publishAgentUpdate(
    app,
    threadId,
    { type: "waiting", inboxItemId: item.id },
    {
      update: async () => ({
        status: "waiting",
        text: item.body,
      }),
    },
  );
}
