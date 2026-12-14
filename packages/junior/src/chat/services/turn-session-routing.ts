import type { AppContext } from "@/app/context-types";
import type {
  Destination,
  SlackDestination,
  Source,
} from "@sentry/junior-plugin-api";
import {
  getDispatchThreadId,
  getDispatchRecord,
} from "@/chat/agent-dispatch/store";
import type { Thread, ThreadStore } from "@/threads/store";
import type { Location } from "@/threads/location";
import type { SessionSource } from "@/chat/source";

/*
 * TODO(dcramer): Remove TurnSessionRouting and this module after every resume
 * reads Source from its Turn and Location from its Conversation, and no caller
 * uses Destination as the Conversation place.
 */
export interface TurnSessionRouting {
  destination: Destination;
  location?: Location;
  source?: SessionSource;
}

export type RequiredTurnSessionRouting = TurnSessionRouting & {
  source: SessionSource;
};

async function loadThreadChain(
  threadId: string,
  threadStore: ThreadStore,
): Promise<Thread[]> {
  const chain: Thread[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined = threadId;
  /* oxlint-disable no-await-in-loop -- Each step reads the parent of the Conversation before. */
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const thread = await threadStore.get({
      conversationId: cursor,
    });
    if (!thread) {
      break;
    }
    chain.push(thread);
    cursor = thread.parentConversationId;
  }
  /* oxlint-enable no-await-in-loop */
  return chain;
}

function slackSourceForDestination(args: {
  destination: SlackDestination;
  source?: SessionSource | undefined;
}): SessionSource | undefined {
  if (
    args.source?.kind !== "slack" ||
    args.source.channelId !== args.destination.channelId
  ) {
    return undefined;
  }

  const threadTs = args.source.threadTs?.trim();
  return {
    kind: "slack",
    visibility: args.source.visibility ?? "public",
    teamId: args.source.teamId?.trim() || args.destination.teamId,
    channelId: args.source.channelId,
    ...(threadTs ? { threadTs } : undefined),
  };
}

export async function resolveThreadRouting(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
  },
): Promise<TurnSessionRouting | undefined> {
  const threadStore = args.conversationStore ?? app.stores.conversations;
  const chain = await loadThreadChain(args.conversationId, threadStore);

  let destination: Destination | undefined;
  let source: SessionSource | undefined;
  let location: Thread["location"];

  for (const thread of chain) {
    destination ??= thread.destination;
    source ??= thread.sessionSource;
    location ??= thread.location;
    if (destination && source) {
      break;
    }
  }

  if (!destination) {
    return undefined;
  }

  if (destination.platform === "slack") {
    const slackSource = slackSourceForDestination({ destination, source });
    return {
      destination,
      ...(location ? { location } : undefined),
      ...(slackSource ? { source: slackSource } : undefined),
    };
  }

  return {
    destination,
    ...(location ? { location } : undefined),
    ...(source ? { source } : undefined),
  };
}

export async function resolveTurnSessionRouting(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
  },
): Promise<RequiredTurnSessionRouting> {
  const routing = await resolveThreadRouting(app, args);
  if (!routing?.destination || !routing.source) {
    throw new Error(
      `Conversation ${args.conversationId} is missing durable routing metadata`,
    );
  }
  return {
    destination: routing.destination,
    ...(routing.location ? { location: routing.location } : undefined),
    source: routing.source,
  };
}

export interface TurnResumeRouting {
  destination: Destination;
  location?: Location;
  source: Source;
}

export async function resolveTurnResumeRouting(
  app: Pick<AppContext, "state" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    dispatchId?: string | undefined;
  },
): Promise<TurnResumeRouting> {
  if (!args.dispatchId) {
    return await resolveTurnSessionRouting(app, args);
  }
  const dispatch = await getDispatchRecord(app, args.dispatchId);
  if (!dispatch) {
    throw new Error(`Dispatch record is missing for ${args.dispatchId}`);
  }
  const dispatchThreadId = getDispatchThreadId(dispatch);
  if (dispatchThreadId !== args.conversationId) {
    throw new Error(
      `Dispatch ${dispatch.id} belongs to ${dispatchThreadId}, not ${args.conversationId}`,
    );
  }
  const location = (await resolveThreadRouting(app, args))?.location;
  return {
    destination: dispatch.destination,
    ...(location ? { location } : undefined),
    source: dispatch.source,
  };
}
