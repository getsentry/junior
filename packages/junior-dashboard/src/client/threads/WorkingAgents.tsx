import { useContext } from "react";
import { Bot, MessagesSquare } from "lucide-react";
import { Link } from "react-router";
import type { ThreadChildAgent } from "@sentry/junior/api/schema";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLinkItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { FeedThreads } from "./feedThreads";
import { childOpener, childState, childTitle } from "./ThreadAgents";
import { useThreadChildAgents } from "./ThreadChildAgents";
import type { ThreadDrawerTarget } from "./ThreadDrawer";
import { StatusIndicator } from "./StatusIndicator";
import { useWorkingTime } from "./TranscriptLiveStep";
import { useWorkingAgentsSetting } from "./workingAgentsSetting";

/**
 * Show the direct child agents that work now above the message box: a pill
 * with their count, and a menu that opens each one. It shows nothing while
 * none works, or when this browser turned it off.
 */
export function WorkingAgents(props: {
  /** The Conversation has child agents, so their list is worth a read. */
  hasChildAgents: boolean;
  onOpenTask(target: ThreadDrawerTarget): void;
  threadId: string;
}) {
  const [shown] = useWorkingAgentsSetting();
  const agents =
    useThreadChildAgents(props.threadId, shown && props.hasChildAgents).data
      ?.agents ?? [];
  // Like the details panel, a child counts while its own children work.
  const working = agents.filter(
    (agent) => childState(agent, false) === "running",
  );
  if (!shown || working.length === 0) return null;
  const label = `${working.length} agent${working.length === 1 ? "" : "s"}`;
  return (
    <div className="flex pb-1.5 md:pb-2">
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`${label} working`}
          className="inline-flex h-6 items-center gap-1.5 rounded-md border border-dashboard-border bg-dashboard-bg px-2 font-sans text-xs text-dashboard-text-muted transition-colors hover:bg-dashboard-surface-hover hover:text-dashboard-text focus-visible:outline-2 focus-visible:outline-dashboard-focus data-popup-open:bg-dashboard-surface-hover data-popup-open:text-dashboard-text"
        >
          <StatusIndicator state="working" />
          <span className="tabular-nums">{label}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          aria-label="Working agents"
          className="w-[min(24rem,calc(100vw-1rem))]"
          side="top"
        >
          {working.map((agent) => (
            <WorkingAgentItem
              agent={agent}
              key={agent.threadId}
              onOpenTask={props.onOpenTask}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** One working child agent: its kind, name, title, and time at work. */
function WorkingAgentItem(props: {
  agent: ThreadChildAgent;
  onOpenTask(target: ThreadDrawerTarget): void;
}) {
  const { agent } = props;
  const feedThread = useContext(FeedThreads).get(agent.threadId);
  const title = childTitle(agent, feedThread?.displayTitle);
  const elapsed = useWorkingTime(
    agent.workingSince ? Date.parse(agent.workingSince) : undefined,
  );
  const Icon = agent.kind === "thread" ? MessagesSquare : Bot;
  // The name leads only when the title is something else.
  const name = agent.name && agent.name !== title ? agent.name : undefined;
  const content = (
    <>
      <Icon aria-hidden="true" />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        {name ? (
          <span className="shrink-0 font-semibold text-dashboard-text">
            {name}
          </span>
        ) : null}
        <span className="min-w-0 truncate" title={title}>
          {title}
        </span>
      </span>
      {elapsed ? (
        <span className="shrink-0 text-xs text-dashboard-text-muted tabular-nums">
          {elapsed}
        </span>
      ) : null}
    </>
  );
  const opener = childOpener(agent, props.onOpenTask);
  return "to" in opener ? (
    <DropdownMenuLinkItem render={<Link to={opener.to} />}>
      {content}
    </DropdownMenuLinkItem>
  ) : (
    <DropdownMenuItem onClick={opener.onClick}>{content}</DropdownMenuItem>
  );
}
