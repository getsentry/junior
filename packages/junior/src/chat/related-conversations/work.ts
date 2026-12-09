/**
 * Build the related work for a text: the ranked open Conversations, with
 * their roots, who takes part, and their open code changes. A person's first
 * request and plugin tools both read this one shape. See `rankRelatedWork`.
 */
import type { AppContext } from "@/app/context-types";
import type {
  PluginEmbedder,
  PluginReranker,
  RelatedWorkConversation,
} from "@sentry/junior-plugin-api";
import { listCodeChanges } from "@/chat/code/store";
import { codeChangeUrl, linkedCodeProviders } from "@/chat/code/links";
import { getDashboardConversationLink } from "@/chat/dashboard-link";
import type { ConversationSearchResult } from "@/conversations/search";
import { mapBounded } from "@/fan-out";
import {
  listRelatedParticipants,
  type RelatedParticipants,
} from "./participants";
import { rankRelatedWork, type RelatedWorkRanking } from "./rank";

// Short enough that three Conversations stay a small part of the prompt.
const MAX_SUMMARY_CHARS = 300;

type RelatedWorkApp = Pick<
  AppContext,
  "config" | "plugins" | "sql" | "state" | "stores"
>;

interface RelatedCodeChange {
  conversationIds: string[];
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

// A pull request is linked only to the Conversation that opened it, and a
// child agent's work can be its root's pull request.
async function listOpenCodeChanges(
  app: RelatedWorkApp,
  input: {
    conversationIds: string[];
    repository?: string;
    requesterConversationId: string;
  },
): Promise<RelatedCodeChange[]> {
  const byProvider = await mapBounded(
    linkedCodeProviders(app),
    async (provider) =>
      (
        await listCodeChanges(app.sql.db(), provider, {
          conversationIds: input.conversationIds,
          ...(input.repository
            ? { repository: { name: input.repository } }
            : undefined),
          state: "open",
        })
      ).map((change) => ({ change, provider })),
  );
  return byProvider
    .flat()
    .filter(
      ({ change }) =>
        !change.conversationIds.includes(input.requesterConversationId),
    )
    .map(({ change, provider }) => {
      const url = codeChangeUrl(app, {
        number: change.number,
        provider,
        repository: change.repository.name,
      });
      return {
        conversationIds: change.conversationIds,
        ref: `${change.repository.name}#${change.number}`,
        ...(change.title ? { title: change.title } : undefined),
        ...(url ? { url } : undefined),
      };
    });
}

async function toRelatedWorkConversation(
  app: RelatedWorkApp,
  result: ConversationSearchResult,
  participants: RelatedParticipants | undefined,
  codeChanges: RelatedCodeChange[],
): Promise<RelatedWorkConversation> {
  const url = getDashboardConversationLink(app, result.conversationId);
  const root =
    result.rootConversationId === result.conversationId
      ? undefined
      : await app.stores.conversations.get({
          conversationId: result.rootConversationId,
        });
  const rootUrl =
    root && getDashboardConversationLink(app, root.conversationId);
  const owners = [result.conversationId, result.rootConversationId];
  return {
    conversation_id: result.conversationId,
    ...(result.title ? { title: result.title } : undefined),
    status: result.status,
    ...(url ? { url } : undefined),
    ...(root
      ? {
          root_conversation_id: root.conversationId,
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
      .filter((change) =>
        change.conversationIds.some((id) => owners.includes(id)),
      )
      .map(({ conversationIds: _conversationIds, ...change }) => change),
  };
}

/**
 * Find the related work for `query` from the requester Conversation. With
 * `repository`, list only code changes in that repository.
 */
export async function findRelatedWork(
  app: RelatedWorkApp,
  input: {
    embedder: PluginEmbedder;
    query: string;
    repository?: string;
    requesterConversationId: string;
    /** The person who asks, to name them `you` in participants. */
    requesterUserId: () => Promise<string | undefined>;
    reranker: PluginReranker;
  },
): Promise<{
  conversations: RelatedWorkConversation[];
  ranking: RelatedWorkRanking;
}> {
  const ranking = await rankRelatedWork(app, input);
  const top = ranking.results;
  if (top.length === 0) return { conversations: [], ranking };
  const rootConversationIds = [
    ...new Set(top.map((result) => result.rootConversationId)),
  ];
  const [participants, codeChanges] = await Promise.all([
    input.requesterUserId().then((requesterUserId) =>
      listRelatedParticipants(app.sql.db(), {
        requesterUserId,
        rootConversationIds,
      }),
    ),
    listOpenCodeChanges(app, {
      conversationIds: [
        ...new Set([
          ...top.map((result) => result.conversationId),
          ...rootConversationIds,
        ]),
      ],
      ...(input.repository ? { repository: input.repository } : undefined),
      requesterConversationId: input.requesterConversationId,
    }),
  ]);
  const conversations = await mapBounded(top, (result) =>
    toRelatedWorkConversation(
      app,
      result,
      participants.get(result.rootConversationId),
      codeChanges,
    ),
  );
  return { conversations, ranking };
}
