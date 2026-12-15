import {
  PluginInboxItemOwnerError,
  type PluginThreadAnnotations,
  type PluginThreadInboxItems,
  type PluginLogger,
} from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import * as z from "zod";
import { githubConversationIds } from "../conversation-footer.js";
import { GITHUB_INBOX_SUBJECTS, issueSubject } from "../inbox-subjects.js";
import { isBotLogin } from "./ownership.js";

const FOOTER_READ_CONCURRENCY = 4;

const ITEM_ACTIONS = new Set([
  "assigned",
  "closed",
  "deleted",
  "reopened",
  "transferred",
  "unassigned",
]);
const GONE_ACTIONS = new Set(["deleted", "transferred"]);

const login = z.object({ login: z.string().min(1) });

const issueEventSchema = z.object({
  action: z.string(),
  assignee: login.nullish(),
  issue: z.object({
    assignees: z.array(login).nullish(),
    body: z.string().nullish(),
    html_url: z.string(),
    id: z.number().int().positive(),
    number: z.number().int().positive(),
    pull_request: z.unknown().optional(),
    state: z.string(),
    user: login,
  }),
});

export interface GitHubIssueItemEvent {
  asked: string[];
  assignees: string[];
  conversationIds: string[];
  issueId: string;
  number: number;
  open: boolean;
  url: string;
}

export function normalizeGitHubIssueItemEvent(args: {
  body: unknown;
  botEmail?: string | undefined;
}): GitHubIssueItemEvent | undefined {
  const parsed = issueEventSchema.safeParse(args.body);
  if (!parsed.success || !ITEM_ACTIONS.has(parsed.data.action)) {
    return undefined;
  }
  const { action, assignee, issue } = parsed.data;
  if (issue.pull_request !== undefined) return undefined;
  if (!isBotLogin(issue.user.login, args.botEmail)) return undefined;
  const conversationIds = githubConversationIds(issue.body);
  if (conversationIds.length === 0) return undefined;
  const assignees = (issue.assignees ?? []).map((person) => person.login);
  return {
    asked:
      action === "reopened"
        ? assignees
        : action === "assigned" && assignee
          ? [assignee.login]
          : [],
    assignees,
    conversationIds,
    issueId: String(issue.id),
    number: issue.number,
    open: !GONE_ACTIONS.has(action) && issue.state === "open",
    url: issue.html_url,
  };
}

async function issueOwner(
  annotations: PluginThreadAnnotations,
  event: GitHubIssueItemEvent,
): Promise<string | undefined> {
  const saved = await pLimit(FOOTER_READ_CONCURRENCY).map(
    event.conversationIds,
    async (conversationId) => {
      const card = (await annotations.forThread(conversationId).list()).find(
        (annotation) =>
          annotation.kind === "object" &&
          annotation.subject?.kind === GITHUB_INBOX_SUBJECTS.issue &&
          annotation.subject.id === event.issueId,
      );
      return card ? [{ conversationId, createdAt: card.createdAt }] : [];
    },
  );
  let first: { conversationId: string; createdAt: string } | undefined;
  for (const card of saved.flat()) {
    if (
      !first ||
      card.createdAt < first.createdAt ||
      (card.createdAt === first.createdAt &&
        card.conversationId < first.conversationId)
    ) {
      first = card;
    }
  }
  return first?.conversationId;
}

interface SyncArgs {
  annotations: PluginThreadAnnotations;
  event: GitHubIssueItemEvent;
  findLinkedIdentityIds(
    logins: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
  inboxItems: PluginThreadInboxItems;
}

export async function syncGitHubIssueItem(
  args: SyncArgs & { log?: Pick<PluginLogger, "warn"> | undefined },
): Promise<void> {
  try {
    await showIssueItem(args);
  } catch (error) {
    if (
      !(error instanceof PluginInboxItemOwnerError) &&
      !(error instanceof Error && error.name === "PluginInboxItemOwnerError")
    ) {
      throw error;
    }
    args.log?.warn("GitHub issue footer does not name its item's owner", {
      "app.github.issue_id": args.event.issueId,
    });
  }
}

async function showIssueItem(args: SyncArgs): Promise<void> {
  const { event } = args;
  const owner = await issueOwner(args.annotations, event);
  if (!owner) return;
  const items = args.inboxItems.forThread(owner);
  const subject = issueSubject(event.issueId);
  if (!event.open) {
    await items.close({
      reason: "The issue is closed.",
      status: "done",
      subject,
    });
    return;
  }
  const linked = await args.findLinkedIdentityIds(event.assignees);
  const identityOf = (person: string) => linked.get(person.toLowerCase());
  const assigneeIdentityIds = event.assignees.flatMap(
    (person) => identityOf(person) ?? [],
  );
  if (assigneeIdentityIds.length === 0) {
    await items.close({
      reason: "Nobody on the issue has a linked account now.",
      status: "done",
      subject,
    });
    return;
  }
  await items.upsert({
    assigneeIdentityIds,
    askedIdentityIds: event.asked.flatMap((person) => identityOf(person) ?? []),
    body: `You are assigned to #${event.number}.\n\n${event.url}`,
    subject,
    waitsOnAssignees: true,
  });
}
