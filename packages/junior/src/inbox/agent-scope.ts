import type { User } from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { isSameTenant, type InboxItemReader } from "@/inbox-items/access";
import type { InboxItem, InboxItemVisibility } from "@/inbox-items/store";
import { INBOX_SUBJECT_KINDS } from "@/inbox-items/subjects";
import { readThreadAccessFromSql, type ProviderTenant } from "@/threads/access";

export interface InboxItemAgentScope {
  actorIsPerson: boolean;
  appUserId?: string;
  inPrivateConversation: boolean;
  reader: InboxItemReader;
  tenant?: ProviderTenant;
  user?: User;
}

export async function readInboxItemAgentScope(
  app: Pick<BaseContext, "sql">,
  context: Pick<
    ToolRuntimeContext,
    "actorIsApp" | "threadId" | "resolveActorIdentity" | "source"
  >,
): Promise<InboxItemAgentScope> {
  const resolved = await context.resolveActorIdentity?.();
  const actor = context.actorIsApp ? undefined : resolved;
  const appUserId = context.actorIsApp ? resolved?.user?.id : undefined;
  const user = actor?.user;
  const automationId =
    context.source.kind === "scheduled_automation" ||
    context.source.kind === "event_automation"
      ? context.source.automationId
      : undefined;
  const current = (
    await readThreadAccessFromSql(app.sql.db(), [context.threadId], user)
  ).get(context.threadId);
  const tenant = current?.tenant;
  return {
    actorIsPerson: actor !== undefined,
    ...(appUserId ? { appUserId } : undefined),
    inPrivateConversation: current?.visibility !== "public",
    reader: {
      threadId: context.threadId,
      ...(automationId ? { automationId } : undefined),
      ...(tenant ? { tenants: [tenant] } : undefined),
    },
    ...(tenant ? { tenant } : undefined),
    ...(user ? { user } : undefined),
  };
}

export function canAgentChangeInboxItem(
  item: InboxItem,
  scope: InboxItemAgentScope,
): boolean {
  if (item.subject.kind !== INBOX_SUBJECT_KINDS.question) return false;
  if (item.owner.kind !== "conversation") return false;
  if (!isSameTenant(item.tenant, scope.tenant)) return false;
  if (item.visibility === "public") return !scope.inPrivateConversation;
  return (
    item.owner.id === scope.reader.threadId ||
    (scope.reader.automationId !== undefined &&
      item.addedByAutomationId === scope.reader.automationId)
  );
}

export async function requireInboxItemLinks(
  app: Pick<BaseContext, "sql">,
  args: {
    allowedIds: ReadonlySet<string>;
    threadIds: readonly string[];
    scope: InboxItemAgentScope;
    tenant: ProviderTenant | undefined;
    visibility: InboxItemVisibility;
  },
): Promise<void> {
  const access = await readThreadAccessFromSql(
    app.sql.db(),
    args.threadIds,
    args.scope.user,
  );
  for (const threadId of args.threadIds) {
    const thread = access.get(threadId);
    if (!thread || !isSameTenant(thread.tenant, args.tenant)) {
      throw new ToolInputError(
        `Thread ${threadId} is not found. Check thread_ids, or search Threads to find the id.`,
      );
    }
    if (args.allowedIds.has(threadId)) continue;
    if (args.visibility === "private") {
      throw new ToolInputError(
        "A private item links only to the Thread that added it. Remove the other ids from `thread_ids`.",
      );
    }
    if (thread.visibility !== "public") {
      throw new ToolInputError(
        thread.canViewPrivateContent
          ? `Thread ${threadId} is private. Only public Threads can be linked.`
          : `Thread ${threadId} is not found. Check thread_ids, or search Threads to find the id.`,
      );
    }
  }
}
