import { useParams } from "react-router";

import { EmptyTelemetry } from "../../../components/EmptyTelemetry";
import { PageFrame } from "../../../components/layout/PageFrame";
import { PaneCollapsedControls } from "../../../components/layout/PaneNav";
import type { ThreadData } from "../../../threads/queries";
import { UnsentAnswersProvider } from "../../../inbox/UnsentAnswers";
import { useSpaceData } from "../../../spaces/queries";
import { ThreadPage } from "../../threads/ThreadPage";
import { ThreadDetailLoading } from "../../threads/ThreadWorkspaceLoading";

/** One Space, which shows its Lead as a Conversation page. */
export function SpacePage(props: {
  /** The Lead's data, from the shell. */
  detail: ThreadData;
}) {
  const { spaceId } = useParams();
  const space = useSpaceData(spaceId);
  const leadId = space.data?.rootConversationId;
  if (leadId) {
    return (
      <section
        aria-label={space.data?.name ?? "Space"}
        className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)] overflow-hidden bg-dashboard-bg"
      >
        <UnsentAnswersProvider conversationId={leadId} key={leadId}>
          <ThreadPage
            conversationId={leadId}
            detail={props.detail}
            sidebarToggle={<PaneCollapsedControls />}
          />
        </UnsentAnswersProvider>
      </section>
    );
  }
  if (space.error) {
    return (
      <PageFrame title="Space">
        <EmptyTelemetry>This Space is unavailable.</EmptyTelemetry>
      </PageFrame>
    );
  }
  return <ThreadDetailLoading />;
}
