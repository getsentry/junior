import type {
  ActorIdentity,
  ThreadDetailReport,
} from "@sentry/junior/api/schema";

import { useDashboardCoreData } from "../../api";
import { ThreadDetails } from "./ThreadDetails";
import { singleGitHubRepository } from "../../threads/ThreadContextTags";
import type { ThreadLink } from "../../threads/ThreadLinkedWork";
import {
  ThreadStats,
  threadCost,
  threadLocation,
  hasThreadStats,
} from "../../threads/ThreadMeta";
import {
  ThreadUsageBreakdown,
  hasThreadUsageBreakdown,
} from "../../threads/ThreadUsageBreakdown";
import type {
  ThreadMemoryEntry,
  ThreadMemoryList,
} from "../../threads/threadMemory";
import type { ThreadDrawerTarget } from "../../threads/ThreadDrawer";
import { GitHubMark } from "../../threads/GitHubMark";
import { SlackMark } from "../../threads/SlackMark";
import { OutboundLink } from "../../components/OutboundLink";
import { threadParticipants } from "../../components/ParticipantAvatarStack";
import { isSpaceRoot } from "../../spaces/spaceRoot";
import { SpaceInstructions } from "../../spaces/SpaceInstructions";
import type { Thread } from "../../types";

/** Render the Conversation details side panel from the page's loaded data. */
export function ThreadDetailsPanel(props: {
  conversation: Thread | undefined;
  conversationId: string;
  detail: ThreadDetailReport | undefined;
  /** True when a sidebar review chip opened details. */
  highlightReview: boolean;
  links: ThreadLink[];
  memoryList: ThreadMemoryList | undefined;
  onClose(): void;
  onOpenSubagent(target: ThreadDrawerTarget): void;
  /** Edit the Space of a Space's root. */
  onEditSpace(): void;
  onSelectMemory(entry: ThreadMemoryEntry): void;
}) {
  const { conversation, detail } = props;
  const viewerEmail = useDashboardCoreData().data?.me.user.email;
  const showUsageBreakdown = hasThreadUsageBreakdown({
    conversation,
    detail,
  });
  const repository = singleGitHubRepository(detail?.annotations);
  const location = threadLocation(conversation, detail);
  const stats = { conversation, detail, showUsageBreakdown };
  return (
    <ThreadDetails
      context={
        // Details is the only desktop place that names the Slack location.
        repository || location ? (
          <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5 text-dashboard-text-muted">
            {repository ? (
              <OutboundLink
                className="inline-flex min-w-0 items-center gap-1.5 hover:text-dashboard-text"
                href={repository.href}
              >
                <GitHubMark className="size-3.5 shrink-0" />
                {repository.label}
              </OutboundLink>
            ) : null}
            {location ? (
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <SlackMark className="size-3.5 shrink-0" />
                {location}
              </span>
            ) : null}
          </p>
        ) : null
      }
      conversationId={props.conversationId}
      cost={(openUsage) =>
        threadCost(conversation, detail, {
          // The cost ends the top row on the right edge.
          align: "right",
          onClick: openUsage,
          placement: "below",
        })
      }
      detail={detail}
      highlightReview={props.highlightReview}
      links={props.links}
      memoryList={props.memoryList}
      onClose={props.onClose}
      onOpenSubagent={props.onOpenSubagent}
      onSelectMemory={props.onSelectMemory}
      participants={withoutViewerWhoLeft(
        threadParticipants(conversation),
        detail,
        viewerEmail,
      )}
      repository={repository?.label}
      spaceInstructions={
        detail?.space && isSpaceRoot(detail) ? (
          <SpaceInstructions
            onEdit={props.onEditSpace}
            spaceId={detail.space.id}
          />
        ) : null
      }
      usage={
        hasThreadStats(stats) || showUsageBreakdown ? (
          <>
            <ThreadStats {...stats} />
            {showUsageBreakdown ? (
              <ThreadUsageBreakdown
                conversation={conversation}
                detail={detail}
              />
            ) : null}
          </>
        ) : null
      }
    />
  );
}

/**
 * The API always lists the root actor. A viewer who left the Conversation
 * is not a participant, so their own avatar leaves the footer.
 */
function withoutViewerWhoLeft(
  participants: readonly ActorIdentity[],
  detail: ThreadDetailReport | undefined,
  viewerEmail: string | undefined,
): readonly ActorIdentity[] {
  if (detail?.isParticipant !== false || !viewerEmail) return participants;
  const viewer = viewerEmail.toLowerCase();
  return participants.filter(
    (participant) => participant.email?.toLowerCase() !== viewer,
  );
}
