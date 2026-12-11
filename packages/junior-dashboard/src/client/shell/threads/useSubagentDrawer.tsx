import { Bot } from "lucide-react";
import { useCallback, useState } from "react";

import {
  ThreadDrawer,
  type ThreadDrawerTarget,
} from "../../threads/ThreadDrawer";
import type { ThreadTranscript, TranscriptViewSubagentPart } from "../../types";

/** Hold the child agent whose transcript shows in a drawer over the page. */
export function useSubagentDrawer() {
  const [target, setTarget] = useState<ThreadDrawerTarget>();
  const openTranscript = useCallback(
    ({
      part,
    }: {
      part: TranscriptViewSubagentPart;
      conversation: ThreadTranscript;
    }) => {
      setTarget({
        ...(part.agentName ? { agentName: part.agentName } : undefined),
        conversationId: part.childConversationId,
        label: part.title ?? part.agentName,
        status: part.status,
      });
    },
    [],
  );
  const drawer = (
    <ThreadDrawer
      icon={
        <Bot
          aria-hidden="true"
          className="shrink-0 text-cyan-300"
          size={16}
          strokeWidth={2}
        />
      }
      onClose={() => setTarget(undefined)}
      target={target}
    />
  );
  return { drawer, open: setTarget, openTranscript };
}
