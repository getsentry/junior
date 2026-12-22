import {
  Bot,
  ChevronRight,
  CornerLeftUp,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import type {
  ActorIdentity,
  ThreadDetailReport,
} from "@sentry/junior/api/schema";

import { DetailsPanel, useDetailsPanel } from "../../components/DetailsPanel";
import { ThreadInboxItems, useThreadNeedsYou } from "../inbox/ThreadInboxItems";
import { threadPath } from "../../threads/threadRoutes";
import {
  ThreadLinkedWork,
  type ThreadLink,
} from "../../threads/ThreadLinkedWork";
import { ThreadMemoryEntries } from "../../threads/ThreadMemories";
import {
  threadMemoryEntries,
  type ThreadMemoryEntry,
  type ThreadMemoryList,
} from "../../threads/threadMemory";
import { ThreadParticipants } from "../../threads/ThreadParticipants";
import { ThreadAgents } from "../../threads/ThreadAgents";
import { ThreadLiveActivity } from "../../live-activities/ThreadLiveActivity";
import { ThreadTodoList, useListedTodos } from "../../threads/ThreadTodos";
import {
  ThreadArtifacts,
  threadArtifacts,
} from "../../threads/ThreadArtifacts";
import {
  ThreadDrawer,
  type ThreadDrawerTarget,
} from "../../threads/ThreadDrawer";
import { DisplayText } from "../../display-text/DisplayText";
import { automationPath } from "../../format";
import { useMobileLayout } from "../../layoutMedia";
import { fadeOverflowClass, fadeWhenOverflowing } from "../../textFade";
import { cn } from "../../styles";

type DetailsView =
  | "details"
  | "needs-you"
  | "agents"
  | "artifacts"
  | "todos"
  | "links"
  | "memories"
  | "usage";

const viewTitles: Record<Exclude<DetailsView, "details">, string> = {
  agents: "Agents",
  artifacts: "Artifacts",
  links: "Linked work",
  memories: "Memories",
  "needs-you": "Needs you",
  todos: "To-dos",
  usage: "Usage",
};

export function ThreadDetails(props: {
  threadId: string;
  context: ReactNode;
  cost(openUsage: (() => void) | undefined): ReactNode;
  detail: ThreadDetailReport | undefined;
  highlightReview: boolean;
  links: ThreadLink[];
  memoryList?: ThreadMemoryList | undefined;
  onClose(): void;
  onOpenSubagent(target: ThreadDrawerTarget): void;
  onSelectMemory(entry: ThreadMemoryEntry): void;
  participants: readonly ActorIdentity[];
  repository?: string | undefined;
  spaceInstructions?: ReactNode;
  usage: ReactNode;
}) {
  const { detail, memoryList } = props;
  const panel = useDetailsPanel();
  const mobile = useMobileLayout();
  const [task, setTask] = useState<ThreadDrawerTarget>();
  const [view, setView] = useState<DetailsView>("details");
  const [needsYouOpenId, setNeedsYouOpenId] = useState<string>();
  const [viewThreadId, setViewThreadId] = useState(props.threadId);
  if (viewThreadId !== props.threadId) {
    setViewThreadId(props.threadId);
    setView("details");
    setTask(undefined);
    setNeedsYouOpenId(undefined);
  }
  const needsYou = useThreadNeedsYou(props.threadId);
  const askingChildIds = new Set(
    needsYou.query.isPlaceholderData
      ? []
      : needsYou.items.map((item) => item.owner.id),
  );
  const canEdit = detail?.isParticipant === true;
  const todos = useListedTodos(props.threadId);
  const hasMemories = Boolean(memoryList?.events.length);
  const origin = threadOrigin(detail);
  const artifacts = threadArtifacts(detail);

  const openTask = (target: ThreadDrawerTarget) => {
    if (mobile) return setTask(target);
    if (!panel) props.onClose();
    props.onOpenSubagent(target);
  };
  const shown: DetailsView =
    (view === "needs-you" && needsYou.items.length === 0) ||
    (view === "memories" && !(memoryList && hasMemories)) ||
    (view === "usage" && !props.usage) ||
    (view === "artifacts" && artifacts.length === 0)
      ? "details"
      : view;
  const title = shown === "details" ? "Details" : viewTitles[shown];
  const cost = props.cost(props.usage ? () => setView("usage") : undefined);

  return (
    <DetailsPanel
      back={
        shown === "details"
          ? undefined
          : { label: "Back to details", onBack: () => setView("details") }
      }
      label="Thread details"
      onClose={props.onClose}
      sheetTitle={shown === "details" ? undefined : title}
      title={
        <h2
          className={cn(
            fadeOverflowClass,
            "m-0 font-sans text-sm font-semibold text-dashboard-text",
          )}
          ref={fadeWhenOverflowing}
        >
          {title}
        </h2>
      }
    >
      <div
        className={cn(
          "grid min-w-0 content-start gap-8 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3",
          bodyInset(panel),
        )}
      >
        {shown === "needs-you" ? (
          <ThreadInboxItems
            all
            threadId={props.threadId}
            highlight={props.highlightReview}
            openId={needsYouOpenId}
            setOpenId={setNeedsYouOpenId}
          />
        ) : shown === "agents" ? (
          <ThreadAgents
            all
            askingChildIds={askingChildIds}
            canEdit={canEdit}
            threadId={props.threadId}
            events={detail?.events}
            onOpenTask={openTask}
          />
        ) : shown === "artifacts" ? (
          <ThreadArtifacts all artifacts={artifacts} />
        ) : shown === "todos" ? (
          <ThreadTodoList threadId={props.threadId} />
        ) : shown === "links" ? (
          <ThreadLinkedWork
            all
            links={props.links}
            repository={props.repository}
          />
        ) : shown === "usage" ? (
          props.usage
        ) : shown === "memories" && memoryList ? (
          <ThreadMemoryEntries
            entries={threadMemoryEntries(memoryList)}
            onSelect={(entry) => {
              if (!panel) props.onClose();
              props.onSelectMemory(entry);
            }}
          />
        ) : (
          <>
            <div className="grid min-w-0 gap-4">
              <ThreadParticipants
                threadId={props.threadId}
                detail={detail}
                participants={props.participants}
                trailing={
                  cost ? (
                    <span className="flex shrink-0 pt-px text-xs tabular-nums text-dashboard-text-muted">
                      {cost}
                    </span>
                  ) : null
                }
              />
              {origin || detail?.summary || props.context ? (
                <div className="grid min-w-0 gap-2">
                  {origin ? <ThreadOrigin origin={origin} /> : null}
                  {detail?.summary ? (
                    <section
                      aria-label="Summary"
                      className="min-w-0 break-words font-sans text-sm leading-6 text-dashboard-text-subtle"
                      id="conversation-summary"
                    >
                      <DisplayText
                        compact
                        mentions={detail?.summaryMentions}
                        text={detail.summary}
                      />
                    </section>
                  ) : null}
                  {props.context}
                </div>
              ) : null}
            </div>
            {props.spaceInstructions}
            <ThreadInboxItems
              threadId={props.threadId}
              highlight={props.highlightReview}
              onShowAll={() => setView("needs-you")}
              openId={needsYouOpenId}
              setOpenId={setNeedsYouOpenId}
            />
            <ThreadAgents
              askingChildIds={askingChildIds}
              canEdit={canEdit}
              threadId={props.threadId}
              events={detail?.events}
              onOpenTask={openTask}
              onShowAll={() => setView("agents")}
            />
            <ThreadArtifacts
              artifacts={artifacts}
              onShowAll={() => setView("artifacts")}
            />
            <ThreadLinkedWork
              links={props.links}
              onShowAll={() => setView("links")}
              repository={props.repository}
            />
            {todos.length > 0 ? (
              <DetailsHeaderLink
                count={todos.length}
                onClick={() => setView("todos")}
                title="To-dos"
              />
            ) : null}
            {hasMemories ? (
              <DetailsHeaderLink
                count={memoryList?.memories.length}
                onClick={() => setView("memories")}
                title="Memories"
              />
            ) : null}
            {detail ? <ThreadLiveActivity threadId={props.threadId} /> : null}
          </>
        )}
      </div>
      {task ? (
        <ThreadDrawer
          icon={
            <Bot
              aria-hidden="true"
              className="shrink-0 text-dashboard-text-muted"
              size={16}
              strokeWidth={2}
            />
          }
          onClose={() => setTask(undefined)}
          target={task}
        />
      ) : null}
    </DetailsPanel>
  );
}

function DetailsHeaderLink(props: {
  count?: number | undefined;
  onClick(): void;
  title: string;
}) {
  return (
    <button
      className="group -mx-1.5 flex min-w-0 items-center justify-between gap-3 rounded-md px-1.5 py-1 text-left [text-rendering:inherit] hover:bg-dashboard-fill-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-dashboard-focus/70"
      onClick={props.onClick}
      type="button"
    >
      <span className="font-sans text-sm font-semibold text-dashboard-text">
        {props.title}
      </span>
      <span className="inline-flex items-center gap-0.5 text-xs tabular-nums text-dashboard-text-muted group-hover:text-dashboard-text">
        {props.count}
        <ChevronRight aria-hidden="true" className="size-3.5" />
      </span>
    </button>
  );
}

type ThreadOriginLink = {
  icon: LucideIcon;
  kind: string;
  label: string;
  to?: string;
};

function threadOrigin(
  detail: ThreadDetailReport | undefined,
): ThreadOriginLink | undefined {
  const parent = detail?.agentTree?.at(-2);
  if (parent) {
    return {
      icon: CornerLeftUp,
      kind: "Parent",
      label: parent.label,
      to: threadPath(parent.threadId),
    };
  }
  const sourceTask = detail?.sourceTask;
  if (!sourceTask) return undefined;
  const automationId = sourceTask.id?.trim();
  return {
    icon: Zap,
    kind: "Automation",
    label: sourceTask.title?.trim() || "Automation",
    ...(automationId ? { to: automationPath(automationId) } : undefined),
  };
}

function bodyInset(panel: boolean) {
  return panel ? "px-5" : "px-4";
}

function ThreadOrigin(props: { origin: ThreadOriginLink }) {
  const { origin } = props;
  const Icon = origin.icon;
  const content = (
    <>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className={fadeOverflowClass} ref={fadeWhenOverflowing}>
        {origin.label}
      </span>
    </>
  );
  const className =
    "flex min-w-0 items-center gap-1.5 text-xs leading-5 text-dashboard-text-muted";
  return origin.to ? (
    <Link
      aria-label={`${origin.kind}: ${origin.label}`}
      className={cn(className, "w-fit max-w-full hover:text-dashboard-text")}
      to={origin.to}
    >
      {content}
    </Link>
  ) : (
    <p className={cn(className, "m-0")}>{content}</p>
  );
}
