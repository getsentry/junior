import type { AppContext } from "@/app/context-types";
import { listCodeChanges } from "@/chat/code/store";
import { mapBounded } from "@/fan-out";
import {
  codeChangeUrl,
  codeRepositoryUrl,
  linkedCodeProviders,
} from "@/chat/code/links";
import { logException, logWarn } from "@/chat/logging";
import { SlackActionError } from "@/chat/slack/client";
import { hasOpenQuestion } from "@/inbox/waiting";
import {
  setCodeChannelProperties,
  setCodeChannelPullRequestView,
  setCodeChannelStatus,
  type CodeChannelStatus,
  type ContextBarItem,
  type PullRequestStatus,
} from "./api";

type SessionApp = Pick<AppContext, "config" | "plugins" | "sql">;

const MAX_CONTEXT_BAR_ITEMS = 5;

export async function showCodeChannelStatus(
  app: Pick<AppContext, "config">,
  channelId: string,
  status: CodeChannelStatus,
): Promise<void> {
  await bestEffort("agents.sessions.setStatus", () =>
    setCodeChannelStatus(app, channelId, status),
  );
}

export async function endCodeChannelTurn(
  app: SessionApp,
  args: { channelId: string; threadId: string },
): Promise<void> {
  await bestEffort("agents.conversations.setView", () =>
    syncCodeChanges(app, args),
  );
  await showCodeChannelStatus(
    app,
    args.channelId,
    (await hasOpenQuestion(app.sql.db(), args.threadId))
      ? "suspended"
      : "active",
  );
}

async function syncCodeChanges(
  app: SessionApp,
  args: { channelId: string; threadId: string },
): Promise<void> {
  const changes = (
    await mapBounded(linkedCodeProviders(app), async (provider) =>
      (
        await listCodeChanges(app.sql.db(), provider, {
          threadIds: [args.threadId],
        })
      ).map((change) => ({ ...change, provider })),
    )
  ).flat();
  if (changes.length === 0) return;
  for (const change of changes) {
    const prUrl = codeChangeUrl(app, {
      number: change.number,
      provider: change.provider,
      repository: change.repository.name,
    });
    if (!prUrl) continue;
    // oxlint-disable-next-line no-await-in-loop -- Slack rate-limits setView per channel.
    await setCodeChannelPullRequestView(app, args.channelId, {
      prUrl,
      viewKey: `${change.repository.name}#${change.number}`,
    });
  }
  const repositories = new Map<string, ContextBarItem>();
  for (const change of changes) {
    const name = change.repository.name;
    const url = codeRepositoryUrl(app, { name, provider: change.provider });
    repositories.set(name, {
      icon: "folder",
      key: `repo:${name}`.slice(0, 64),
      label: name,
      ...(url ? { url } : undefined),
    });
  }
  await setCodeChannelProperties(app, args.channelId, {
    context_bar_items: [...repositories.values()].slice(
      0,
      MAX_CONTEXT_BAR_ITEMS,
    ),
    pr_status: pullRequestStatus(changes.map((change) => change.state)),
  });
}

function pullRequestStatus(
  states: readonly PullRequestStatus[],
): PullRequestStatus {
  if (states.includes("open")) return "open";
  return states.includes("merged") ? "merged" : "closed";
}

async function bestEffort(
  method: string,
  task: () => Promise<void>,
): Promise<void> {
  try {
    await task();
  } catch (error) {
    if (!(error instanceof SlackActionError)) {
      logException(error, "slack.code_channel.sync_failed");
      return;
    }
    logWarn("slack.code_channel.sync_failed", {
      "app.slack.method": method,
      ...(error.apiError
        ? { "app.slack.api_error_code": error.apiError }
        : undefined),
    });
  }
}
