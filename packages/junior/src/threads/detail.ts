import { leadReport, readLeadState } from "@/lead/report";
import { isLead } from "./kind-behavior";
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

function projectThreadDetail(
  app: Pick<AppContext, "config">,
  args: {
    access?: ThreadAccess | undefined;
    appendCursor?: string;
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
    lead?: ThreadDetailReport["lead"];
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
  const threadId = conversation.conversationId;
  const transcriptPurgedAtMs = conversation.transcriptPurgedAtMs;
  const canExposePayload = args.access?.canViewPrivateContent ?? false;
  const modelUsage = transcriptPurgedAtMs === undefined ? args.modelUsage : [];
  const sentryThreadUrl = buildSentryThreadUrl(app, threadId);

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
    ...(canExposePayload && args.lead ? { lead: args.lead } : undefined),
    ...(args.appended ? { appended: true as const } : undefined),
    ...(args.appendCursor ? { appendCursor: args.appendCursor } : undefined),
    ...(canExposePayload && args.participants.length > 0
      ? { authors: args.authors, participants: args.participants }
      : undefined),
    ...(args.previousSeq !== undefined
      ? {
          previousCursor: encodeThreadCursor(app, {
            conversationId: threadId,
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
            conversationId: threadId,
            seq: args.unreadAfterSeq,
          }),
        }
      : undefined),
    ...(args.unreadPage ? { unreadPage: args.unreadPage } : undefined),
    generatedAt: new Date().toISOString(),
    ...(sentryThreadUrl
      ? { sentryConversationUrl: sentryThreadUrl }
      : undefined),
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
  threadId: string,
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
    (await readThreadDetailState(db, threadId, options.viewer, readAccess));
  if (!record || !subtree) return undefined;
  const { access, readPosition } = state;
  const canExposePayload = access?.canViewPrivateContent ?? false;

  const isPurged = record.conversation.transcriptPurgedAtMs !== undefined;
  const after =
    options.after && !options.unreadPage && !isPurged
      ? decodeThreadCursor(app, {
          conversationId: threadId,
          cursor: options.after,
        })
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
        conversationId: threadId,
        limit: options.limit,
      });
      if (newer.nextSeq === undefined) {
        return { appended: true, events: newer.events };
      }
    }
    return readThreadEventPage(app, {
      canExposePayload,
      conversationId: threadId,
      latestTurns: options.latestTurns,
      limit: options.limit,
    });
  };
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
    lead,
    page,
  ] = await Promise.all([
    readThreadAgentTree(
      app,
      {
        conversationId: threadId,
        ...(record.conversation.parentConversationId
          ? { parentConversationId: record.conversation.parentConversationId }
          : undefined),
      },
      readAccess,
    ),
    (canExposePayload
      ? listThreadAnnotationsById(db, subtree).then((saved) =>
          readLiveAnnotations(
            app,
            options.viewer,
            saved.get(threadId) ?? [],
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
    readThreadAuthors(db, threadId),
    readThreadSourceTask(app, {
      conversationId: threadId,
      ...(options.viewer ? { viewer: options.viewer } : undefined),
    }),
    resolveSlackTeamDomains(
      app,
      record.conversation.location?.provider === "slack"
        ? [record.conversation.location.teamId]
        : [],
    ),
    readThreadTreeStates(app, db, subtree),
    canExposePayload && !isPurged && isLead(record.conversation.kind)
      ? readLeadState(db, threadId)
      : undefined,
    readPage(),
  ]);
  const firstSeq = page.events[0]?.seq;
  const unreadAfterSeq =
    readPosition !== undefined &&
    page.previousSeq !== undefined &&
    firstSeq !== undefined &&
    readPosition.lastReadSeq + 1 < firstSeq
      ? readPosition.lastReadSeq
      : undefined;
  const summary = canExposePayload ? record.conversation.summary : undefined;
  const [{ events, summaryMentions }, unreadPage, sidebarAnnotations] =
    await Promise.all([
      startSpan({ name: "Attach conversation mentions", op: "function" }, () =>
        attachThreadMentions(app, executor, threadId, {
          events: page.events.map((event) => formatThreadEventText(app, event)),
          ...(summary ? { summary } : undefined),
        }),
      ),
      options.unreadPage && unreadAfterSeq !== undefined
        ? readThreadEventPageAround(app, {
            canExposePayload,
            conversationId: threadId,
            limit: options.limit,
            seq: unreadAfterSeq,
          })
            .then((around) =>
              threadEventPageReport(app, executor, {
                conversationId: threadId,
                eventHistory: threadEventHistory({ canExposePayload }),
                page: around,
              }),
            )
            .catch(() => undefined)
        : undefined,
      canExposePayload
        ? listThreadSidebarAnnotations(
            app,
            [threadId],
            new Map([[threadId, annotations]]),
          ).then((byThread) => byThread[threadId])
        : undefined,
    ]);
  const appendedAfterSeq = page.appended ? afterSeq : undefined;
  const metrics = metricsByConversation.get(threadId);
  const auxiliaryCosts = auxiliaryCostsByConversation.get(threadId);
  const childAgentTotals = childAgentTotalsReport(metrics, auxiliaryCosts);
  const detail: Parameters<typeof projectThreadDetail>[1] = {
    ...record,
    lead: lead ? leadReport(lead, annotations) : undefined,
    access,
    ...(page.appended ? { appended: true } : undefined),
    ...(isPurged
      ? undefined
      : {
          appendCursor: encodeThreadCursor(app, {
            conversationId: threadId,
            seq: page.events.at(-1)?.seq ?? appendedAfterSeq ?? -1,
            transcript: state.transcriptVersion,
          }),
        }),
    ...state.viewerMarks,
    space: state.space,
    automationTitle: automationTitleByConversation.get(threadId),
    annotations,
    sidebarAnnotations,
    auxiliaryCosts: auxiliaryCosts?.total,
    ...(childAgentTotals ? { childAgentTotals } : undefined),
    ...(summaryMentions.length > 0 ? { summaryMentions } : undefined),
    durationMs: metrics?.durationMs ?? record.durationMs,
    events,
    firstHumanMessageText: firstHumanMessageTextByConversation.get(threadId),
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
  const isRoot = access?.rootConversationId === threadId;
  return {
    ...report,
    ...state.forks,
    ...treeStateByConversation.get(threadId),
    ...(agentTree ? { agentTree } : undefined),
    ...(report.isParticipant && state.autoArchive !== undefined
      ? { autoArchive: state.autoArchive }
      : undefined),
    ...(isRoot &&
    (report.isParticipant
      ? state.joined !== undefined
      : access?.visibility === "public")
      ? { joined: report.isParticipant && state.joined === true }
      : undefined),
    ...(canInviteToThread(access) ? { canInvite: true as const } : undefined),
  };
}

const DETAIL_LATEST_TURNS = 3;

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
  threadId: string,
  options: {
    after?: string | undefined;
    limit?: number | undefined;
    stored?: DetailStateRead;
    unreadPage?: boolean | undefined;
    viewer?: User;
  } = {},
): Promise<ThreadDetailReport | undefined> {
  return await readThreadDetailFromSql(app, threadId, {
    ...options,
    ...(options.limit === undefined
      ? {
          latestTurns: DETAIL_LATEST_TURNS,
          limit: THREAD_EVENT_PAGE_LIMIT,
        }
      : { limit: options.limit }),
  });
}
