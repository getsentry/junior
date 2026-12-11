import { listThreadSidebarAnnotations } from "@/chat/plugins/thread-sidebar";
import type { User } from "@sentry/junior-plugin-api";
import type { Thread } from "@/threads/store";
import type { SpaceRef } from "@/spaces/threads";
import type { AppContext } from "@/app/context-types";
import { startSpan } from "@/chat/sentry";
import { buildSentryThreadUrl } from "@/chat/sentry-links";
import { resolveSlackTeamDomains } from "@/chat/slack/team-domain";
import { readThreadModelUsageFromSql } from "@/chat/pi/sql-model-usage";
import { decodeThreadCursor, encodeThreadCursor } from "./cursor";
import { readThreadAgentTree } from "./agent-tree";
import { readFirstHumanMessageTexts } from "./first-message";
import {
  readThreadEventPage,
  readThreadEventPageAfter,
  readThreadEventPageAround,
} from "./event-page";
import { threadEventPageReport } from "./event-list";
import { formatThreadEventText } from "./display-markdown";
import { attachThreadMentions } from "./mentions";
import { threadEventHistory, threadSummaryFromStoredThread } from "./summary";
import {
  canInviteToThread,
  createThreadAccessReader,
  type ThreadAccess,
} from "./access";
import { readThreadDetailState, type DetailStateRead } from "./detail-etag";
import { childAgentTotalsReport, readThreadTreeMetricsFromSql } from "./usage";
import { readThreadAuxiliaryCostsFromSql } from "./auxiliary-costs";
import { THREAD_EVENT_PAGE_LIMIT } from "./schema/thread";
import type { ThreadDetailReport } from "./schema/thread";
import { objectPreviewImages } from "@/chat/images/objects";
import { listThreadAnnotationsById } from "@/chat/plugins/annotations";
import { readLiveAnnotations } from "@/api/objects/live-annotations";
import { readThreadSourceTask } from "@/automations/read";
import { readAutomationTitlesByThreadId } from "@/automations/execution-stats";
import { readThreadAuthors } from "./participants";
import { readThreadTreeStates } from "./tree-state";

/** Project stored metadata and a bounded event page into a signed history cursor. */
function projectThreadDetail(
  app: Pick<AppContext, "config">,
  args: {
    access?: ThreadAccess | undefined;
    appendCursor?: string;
    /** Events hold only the events after the request's `after` cursor. */
    appended?: boolean;
    pinnedAtMs?: number;
    automationTitle?: string | undefined;
    auxiliaryCosts?: ThreadDetailReport["auxiliaryCosts"] | undefined;
    summaryMentions?: ThreadDetailReport["summaryMentions"];
    childAgentTotals?: ThreadDetailReport["childAgentTotals"];
    conversation: Thread;
    durationMs: number;
    firstHumanMessageText?: string | undefined;
    annotations: NonNullable<ThreadDetailReport["annotations"]>;
    sidebarAnnotations?: ThreadDetailReport["sidebarAnnotations"] | undefined;
    events: ThreadDetailReport["events"];
    locationId?: string;
    modelUsage: NonNullable<ThreadDetailReport["modelUsage"]>;
    participants: NonNullable<ThreadDetailReport["participants"]>;
    authors: NonNullable<ThreadDetailReport["authors"]>;
    previousSeq?: number;
    readPosition?: ThreadDetailReport["readPosition"];
    space: SpaceRef | null;
    sourceTask?: ThreadDetailReport["sourceTask"];
    status: ThreadDetailReport["status"];
    teamDomainByTeamId?: ReadonlyMap<string, string>;
    unreadAfterSeq?: number;
    unreadPage?: ThreadDetailReport["unreadPage"];
    usage: ThreadDetailReport["cumulativeUsage"];
  },
): ThreadDetailReport {
  const { conversation } = args;
  const conversationId = conversation.conversationId;
  const transcriptPurgedAtMs = conversation.transcriptPurgedAtMs;
  const canExposePayload = args.access?.canViewPrivateContent ?? false;
  const modelUsage = transcriptPurgedAtMs === undefined ? args.modelUsage : [];
  const sentryConversationUrl = buildSentryThreadUrl(app, conversationId);

  return {
    ...threadSummaryFromStoredThread({
      access: args.access,
      pinnedAtMs: args.pinnedAtMs,
      automationTitle: args.automationTitle,
      auxiliaryCosts: args.auxiliaryCosts,
      ...(args.childAgentTotals
        ? { childAgentTotals: args.childAgentTotals }
        : undefined),
      conversation,
      durationMs: args.durationMs,
      firstHumanMessageText: args.firstHumanMessageText,
      ...(args.locationId ? { locationId: args.locationId } : undefined),
      space: args.space,
      status: args.status,
      ...(args.teamDomainByTeamId
        ? { teamDomainByTeamId: args.teamDomainByTeamId }
        : undefined),
      usage: args.usage,
    }),
    annotations: canExposePayload ? args.annotations : [],
    sidebarAnnotations: canExposePayload ? args.sidebarAnnotations : undefined,
    ...(canExposePayload && args.summaryMentions
      ? { summaryMentions: args.summaryMentions }
      : undefined),
    events: args.events,
    ...(args.appended ? { appended: true as const } : undefined),
    ...(args.appendCursor ? { appendCursor: args.appendCursor } : undefined),
    ...(canExposePayload && args.participants.length > 0
      ? { authors: args.authors, participants: args.participants }
      : undefined),
    ...(args.previousSeq !== undefined
      ? {
          previousCursor: encodeThreadCursor(app, {
            conversationId,
            seq: args.previousSeq,
          }),
        }
      : undefined),
    ...(modelUsage.length > 0 ? { modelUsage } : undefined),
    eventHistory: threadEventHistory({
      canExposePayload,
      ...(transcriptPurgedAtMs === undefined
        ? undefined
        : { transcriptPurgedAtMs }),
    }),
    ...(args.readPosition ? { readPosition: args.readPosition } : undefined),
    ...(args.unreadAfterSeq !== undefined
      ? {
          unreadCursor: encodeThreadCursor(app, {
            conversationId,
            seq: args.unreadAfterSeq,
          }),
        }
      : undefined),
    ...(args.unreadPage ? { unreadPage: args.unreadPage } : undefined),
    generatedAt: new Date().toISOString(),
    ...(sentryConversationUrl ? { sentryConversationUrl } : undefined),
    ...(args.sourceTask ? { sourceTask: args.sourceTask } : undefined),
  };
}

async function readThreadDetailFromSql(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "slackAdapter"
    | "slackTeamDomains"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  conversationId: string,
  options: {
    after?: string | undefined;
    latestTurns?: number;
    limit: number;
    stored?: DetailStateRead;
    unreadPage?: boolean | undefined;
    viewer?: User;
  },
): Promise<ThreadDetailReport | undefined> {
  const executor = app.sql;
  const db = executor.db();
  const readAccess = createThreadAccessReader(db, options.viewer);
  const { record, state, subtree } =
    options.stored ??
    (await readThreadDetailState(
      db,
      conversationId,
      options.viewer,
      readAccess,
    ));
  if (!record || !subtree) return undefined;
  const { access, readPosition } = state;
  const canExposePayload = access?.canViewPrivateContent ?? false;

  const isPurged = record.conversation.transcriptPurgedAtMs !== undefined;
  // A poll extends the events that it has only while they still project the
  // same way. The first read of a visit asks for the unread page, which needs
  // the latest page.
  const after =
    options.after && !options.unreadPage && !isPurged
      ? decodeThreadCursor(app, { conversationId, cursor: options.after })
      : undefined;
  const afterSeq =
    after && after.transcript === state.transcriptVersion
      ? after.seq
      : undefined;
  const readPage = async (): Promise<
    Awaited<ReturnType<typeof readThreadEventPage>> & {
      appended?: true;
    }
  > => {
    if (isPurged) return { events: [] };
    if (afterSeq !== undefined) {
      const newer = await readThreadEventPageAfter(app, {
        afterSeq,
        canExposePayload,
        conversationId,
        limit: options.limit,
      });
      // A reader more than a page behind gets the latest page instead.
      if (newer.nextSeq === undefined) {
        return { appended: true, events: newer.events };
      }
    }
    return readThreadEventPage(app, {
      canExposePayload,
      conversationId,
      latestTurns: options.latestTurns,
      limit: options.limit,
    });
  };
  // Access is known, so the event page reads beside the metadata.
  const [
    agentTree,
    annotations,
    automationTitleByConversation,
    auxiliaryCostsByConversation,
    firstHumanMessageTextByConversation,
    modelUsage,
    metricsByConversation,
    people,
    sourceTask,
    teamDomainByTeamId,
    treeStateByConversation,
    page,
  ] = await Promise.all([
    readThreadAgentTree(
      app,
      {
        conversationId,
        ...(record.conversation.parentConversationId
          ? { parentConversationId: record.conversation.parentConversationId }
          : undefined),
      },
      readAccess,
    ),
    // Only a viewer who can see private content gets the annotations, so
    // only they read the objects. A page load reads only the caches.
    (canExposePayload
      ? listThreadAnnotationsById(db, subtree).then((saved) =>
          readLiveAnnotations(
            app,
            options.viewer,
            saved.get(conversationId) ?? [],
            "title",
            { cacheOnly: true },
          ),
        )
      : Promise.resolve([])
    ).then((live) =>
      live.map((annotation) => {
        const previewImages = objectPreviewImages(app, annotation);
        return previewImages ? { ...annotation, previewImages } : annotation;
      }),
    ),
    readAutomationTitlesByThreadId(app, [record.conversation]),
    readThreadAuxiliaryCostsFromSql(app, db, subtree),
    readFirstHumanMessageTexts(db, [record.conversation]),
    isPurged
      ? Promise.resolve([])
      : readThreadModelUsageFromSql(app, executor, subtree),
    readThreadTreeMetricsFromSql(db, subtree),
    readThreadAuthors(db, conversationId),
    readThreadSourceTask(app, {
      conversationId,
      ...(options.viewer ? { viewer: options.viewer } : undefined),
    }),
    resolveSlackTeamDomains(
      app,
      record.conversation.location?.provider === "slack"
        ? [record.conversation.location.teamId]
        : [],
    ),
    readThreadTreeStates(app, db, subtree),
    readPage(),
  ]);
  // Events hold the latest page. A reader who is further behind starts from
  // their read position instead, so they need a cursor there.
  const firstSeq = page.events[0]?.seq;
  const unreadAfterSeq =
    readPosition !== undefined &&
    page.previousSeq !== undefined &&
    firstSeq !== undefined &&
    readPosition.lastReadSeq + 1 < firstSeq
      ? readPosition.lastReadSeq
      : undefined;
  // The summary is shown only to viewers who can see private content.
  const summary = canExposePayload ? record.conversation.summary : undefined;
  const [{ events, summaryMentions }, unreadPage, sidebarAnnotations] =
    await Promise.all([
      startSpan({ name: "Attach conversation mentions", op: "function" }, () =>
        attachThreadMentions(app, executor, conversationId, {
          events: page.events.map((event) => formatThreadEventText(app, event)),
          ...(summary ? { summary } : undefined),
        }),
      ),
      // Only the first read of a visit asks for this page, not each poll. The
      // page is optional: without it, the dashboard reads it with an `around`
      // request, which reports the same failure on its own route. So a failed
      // page must not fail the detail.
      options.unreadPage && unreadAfterSeq !== undefined
        ? readThreadEventPageAround(app, {
            canExposePayload,
            conversationId,
            limit: options.limit,
            seq: unreadAfterSeq,
          })
            .then((around) =>
              threadEventPageReport(app, executor, {
                conversationId,
                eventHistory: threadEventHistory({ canExposePayload }),
                page: around,
              }),
            )
            .catch(() => undefined)
        : undefined,
      canExposePayload
        ? listThreadSidebarAnnotations(
            app,
            [conversationId],
            new Map([[conversationId, annotations]]),
          ).then((byConversation) => byConversation[conversationId])
        : undefined,
    ]);
  // A poll with no newer events keeps the cursor that it sent.
  const appendedAfterSeq = page.appended ? afterSeq : undefined;
  const metrics = metricsByConversation.get(conversationId);
  const auxiliaryCosts = auxiliaryCostsByConversation.get(conversationId);
  const childAgentTotals = childAgentTotalsReport(metrics, auxiliaryCosts);
  const detail: Parameters<typeof projectThreadDetail>[1] = {
    ...record,
    access,
    ...(page.appended ? { appended: true } : undefined),
    ...(isPurged
      ? undefined
      : {
          appendCursor: encodeThreadCursor(app, {
            conversationId,
            seq: page.events.at(-1)?.seq ?? appendedAfterSeq ?? -1,
            transcript: state.transcriptVersion,
          }),
        }),
    ...state.viewerMarks,
    space: state.space,
    automationTitle: automationTitleByConversation.get(conversationId),
    annotations,
    sidebarAnnotations,
    auxiliaryCosts: auxiliaryCosts?.total,
    ...(childAgentTotals ? { childAgentTotals } : undefined),
    ...(summaryMentions.length > 0 ? { summaryMentions } : undefined),
    durationMs: metrics?.durationMs ?? record.durationMs,
    events,
    firstHumanMessageText:
      firstHumanMessageTextByConversation.get(conversationId),
    modelUsage,
    authors: people.authors,
    participants: people.participants,
    ...(sourceTask ? { sourceTask } : undefined),
    status: record.status,
    teamDomainByTeamId,
    ...(page.previousSeq === undefined
      ? undefined
      : { previousSeq: page.previousSeq }),
    ...(readPosition ? { readPosition } : undefined),
    ...(unreadAfterSeq === undefined ? undefined : { unreadAfterSeq }),
    ...(unreadPage ? { unreadPage } : undefined),
    usage: metrics?.usage ?? record.usage ?? undefined,
  };
  const report = startSpan(
    { name: "Project conversation detail", op: "function" },
    () => projectThreadDetail(app, detail),
  );
  const isRoot = access?.rootConversationId === conversationId;
  return {
    ...report,
    ...state.forks,
    ...treeStateByConversation.get(conversationId),
    ...(agentTree ? { agentTree } : undefined),
    ...(report.isParticipant && state.autoArchive !== undefined
      ? { autoArchive: state.autoArchive }
      : undefined),
    // Only a root is joined or left. A child follows its root. A person who
    // is not a Participant of a public root can Join it.
    ...(isRoot &&
    (report.isParticipant
      ? state.joined !== undefined
      : access?.visibility === "public")
      ? { joined: report.isParticipant && state.joined === true }
      : undefined),
    ...(canInviteToThread(access)
      ? { canInvite: true as const }
      : undefined),
    ...(isRoot &&
    report.isParticipant &&
    access?.visibility !== "public" &&
    !record.conversation.spaceId
      ? { canPublish: true as const }
      : undefined),
  };
}

/** Turns in the default page: enough to read the latest exchange in context. */
const DETAIL_LATEST_TURNS = 3;

/**
 * Load one conversation from its canonical event history. Without `limit`,
 * events hold the latest Turns, up to the default limit.
 */
export async function readThreadDetail(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "slackAdapter"
    | "slackTeamDomains"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  conversationId: string,
  options: {
    /** An `appendCursor`: return only newer events when it still applies. */
    after?: string | undefined;
    limit?: number | undefined;
    /** The record and state that the route already read for the ETag. */
    stored?: DetailStateRead;
    /** Also read the page around the read position. */
    unreadPage?: boolean | undefined;
    viewer?: User;
  } = {},
): Promise<ThreadDetailReport | undefined> {
  return await readThreadDetailFromSql(app, conversationId, {
    ...options,
    ...(options.limit === undefined
      ? {
          latestTurns: DETAIL_LATEST_TURNS,
          limit: THREAD_EVENT_PAGE_LIMIT,
        }
      : { limit: options.limit }),
  });
}
