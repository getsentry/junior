import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type {
  PluginEmbedder,
  PluginReranker,
  RelatedWorkThread,
} from "@sentry/junior-plugin-api";
import { listCodeChanges } from "@/chat/code/store";
import { codeChangeUrl, linkedCodeProviders } from "@/chat/plugins/code-links";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import type { ThreadSearchResult } from "@/threads/search";
import { mapBounded } from "@/fan-out";
import {
  listRelatedParticipants,
  type RelatedParticipants,
} from "./participants";
import { rankRelatedWork, type RelatedWorkRanking } from "./rank";

const MAX_SUMMARY_CHARS = 300;

type RelatedWorkApp = Pick<BaseContext, "config" | "sql" | "state"> &
  Pick<ThreadsContext, "stores"> &
  Pick<PluginsContext, "plugins" | "coreRegistrations">;

interface RelatedCodeChange {
  threadIds: string[];
  ref: string;
  title?: string;
  url?: string;
}

function renderParticipants(participants: RelatedParticipants): string {
  return [
    ...participants.names,
    ...(participants.others > 0 ? [`+${participants.others}`] : []),
  ].join(", ");
}

function truncateSummary(summary: string): string {
  return summary.length > MAX_SUMMARY_CHARS
    ? `${summary.slice(0, MAX_SUMMARY_CHARS)}…`
    : summary;
}

async function listOpenCodeChanges(
  app: RelatedWorkApp,
  input: {
    threadIds: string[];
    repository?: string;
    requesterThreadId: string;
  },
): Promise<RelatedCodeChange[]> {
  const byProvider = await mapBounded(
    linkedCodeProviders(app),
    async (provider) =>
      (
        await listCodeChanges(app.sql.db(), provider, {
          threadIds: input.threadIds,
          ...(input.repository
            ? { repository: { name: input.repository } }
            : undefined),
          state: "open",
        })
      ).map((change) => ({ change, provider })),
  );
  return byProvider
    .flat()
    .filter(({ change }) => !change.threadIds.includes(input.requesterThreadId))
    .map(({ change, provider }) => {
      const url = codeChangeUrl(app, {
        number: change.number,
        provider,
        repository: change.repository.name,
      });
      return {
        threadIds: change.threadIds,
        ref: `${change.repository.name}#${change.number}`,
        ...(change.title ? { title: change.title } : undefined),
        ...(url ? { url } : undefined),
      };
    });
}

async function toRelatedWorkThread(
  app: RelatedWorkApp,
  result: ThreadSearchResult,
  participants: RelatedParticipants | undefined,
  codeChanges: RelatedCodeChange[],
): Promise<RelatedWorkThread> {
  const url = getDashboardThreadLink(app, result.threadId);
  const root =
    result.rootThreadId === result.threadId
      ? undefined
      : await app.stores.threads.get({
          threadId: result.rootThreadId,
        });
  const rootUrl = root && getDashboardThreadLink(app, root.threadId);
  const owners = [result.threadId, result.rootThreadId];
  return {
    thread_id: result.threadId,
    ...(result.title ? { title: result.title } : undefined),
    status: result.status,
    ...(url ? { url } : undefined),
    ...(root
      ? {
          root_thread_id: root.threadId,
          ...(root.title ? { root_title: root.title } : undefined),
          ...(rootUrl ? { root_url: rootUrl } : undefined),
        }
      : undefined),
    ...(participants
      ? { participants: renderParticipants(participants) }
      : undefined),
    updated_at: new Date(result.updatedAtMs).toISOString(),
    ...(result.summary
      ? { summary: truncateSummary(result.summary) }
      : undefined),
    code_changes: codeChanges
      .filter((change) => change.threadIds.some((id) => owners.includes(id)))
      .map(({ threadIds: _threadIds, ...change }) => change),
  };
}

export async function findRelatedWork(
  app: ObjectCardsContext & RelatedWorkApp,
  input: {
    embedder: PluginEmbedder;
    query: string;
    repository?: string;
    requesterThreadId: string;
    requesterUserId: () => Promise<string | undefined>;
    reranker: PluginReranker;
  },
): Promise<{
  conversations: RelatedWorkThread[];
  ranking: RelatedWorkRanking;
}> {
  const ranking = await rankRelatedWork(app, input);
  const top = ranking.results;
  if (top.length === 0) return { conversations: [], ranking };
  const rootThreadIds = [...new Set(top.map((result) => result.rootThreadId))];
  const [participants, codeChanges] = await Promise.all([
    input.requesterUserId().then((requesterUserId) =>
      listRelatedParticipants(app.sql.db(), {
        requesterUserId,
        rootThreadIds,
      }),
    ),
    listOpenCodeChanges(app, {
      threadIds: [
        ...new Set([...top.map((result) => result.threadId), ...rootThreadIds]),
      ],
      ...(input.repository ? { repository: input.repository } : undefined),
      requesterThreadId: input.requesterThreadId,
    }),
  ]);
  const threads = await mapBounded(top, (result) =>
    toRelatedWorkThread(
      app,
      result,
      participants.get(result.rootThreadId),
      codeChanges,
    ),
  );
  return { conversations: threads, ranking };
}
