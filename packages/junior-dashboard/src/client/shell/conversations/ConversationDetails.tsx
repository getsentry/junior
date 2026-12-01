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
  ConversationDetailReport,
} from "@sentry/junior/api/schema";

import { DetailsPanel, useDetailsPanel } from "../../components/DetailsPanel";
import {
  ConversationInboxItems,
  useConversationNeedsYou,
} from "../inbox/ConversationInboxItems";
import { conversationPath } from "../../conversations/conversationRoutes";
import {
  ConversationLinkedWork,
  type ConversationLink,
} from "../../conversations/ConversationLinkedWork";
import { ConversationMemoryEntries } from "../../conversations/ConversationMemories";
import {
  conversationMemoryEntries,
  type ConversationMemoryEntry,
  type ConversationMemoryList,
} from "../../conversations/conversationMemory";
import { ConversationParticipants } from "../../conversations/ConversationParticipants";
import { ConversationAgents } from "../../conversations/ConversationAgents";
import { ConversationTodoList } from "../../conversations/ConversationTodos";
import {
  ConversationDrawer,
  type ConversationDrawerTarget,
} from "../../conversations/ConversationDrawer";
import { DisplayText } from "../../display-text/DisplayText";
import { automationPath } from "../../format";
import { useMobileLayout } from "../../layoutMedia";
import { fadeOverflowClass, fadeWhenOverflowing } from "../../textFade";
import { cn } from "../../styles";

type DetailsView =
  | "details"
  | "agents"
  | "todos"
  | "links"
  | "memories"
  | "usage";

const viewTitles: Record<Exclude<DetailsView, "details">, string> = {
  agents: "Agents",
  links: "Linked work",
  memories: "Memories",
  todos: "To-dos",
  usage: "Usage",
};

/**
 * Show what a Conversation is and where its work stands, top to bottom:
 * one row with the Participants, the cost, and Usage and Memories, which
 * open in place of the details; then where it came from, the summary, a
 * Space's instructions, what needs the viewer, its Agents, To-dos, and its
 * linked work.
 */
export function ConversationDetails(props: {
  conversationId: string;
  /** The repository and Slack location line under the summary. */
  context: ReactNode;
  /** The estimated cost, or null before there is one. */
  cost: ReactNode;
  detail: ConversationDetailReport | undefined;
  /** True when a sidebar review chip opened details. */
  highlightReview: boolean;
  links: ConversationLink[];
  memoryList?: ConversationMemoryList | undefined;
  onClose(): void;
  /**
   * Open one Task transcript. A details sheet closes first. A phone opens
   * the Task in a sheet over details instead, so this does not run there.
   */
  onOpenSubagent(target: ConversationDrawerTarget): void;
  /** Show the Turn that recalled or captured one memory. */
  onSelectMemory(entry: ConversationMemoryEntry): void;
  participants: readonly ActorIdentity[];
  /** The one GitHub repository of the linked work, for short refs. */
  repository?: string | undefined;
  /** A Space root's instructions. */
  spaceInstructions?: ReactNode;
  /** The Usage view: totals and the breakdown. Null when it has none. */
  usage: ReactNode;
}) {
  const { detail, memoryList } = props;
  const panel = useDetailsPanel();
  const mobile = useMobileLayout();
  const [task, setTask] = useState<ConversationDrawerTarget>();
  const [view, setView] = useState<DetailsView>("details");
  const [viewConversationId, setViewConversationId] = useState(
    props.conversationId,
  );
  if (viewConversationId !== props.conversationId) {
    setViewConversationId(props.conversationId);
    setView("details");
    setTask(undefined);
  }
  const needsYou = useConversationNeedsYou(props.conversationId);
  // Items kept from the last Conversation must not hide this one's To-dos.
  const needsYouTodoIds = new Set(
    needsYou.query.isPlaceholderData
      ? []
      : needsYou.items.flatMap((item) =>
          // A child's To-do is not in this Conversation's list.
          item.todoId === undefined || item.owner.id !== props.conversationId
            ? []
            : [item.todoId],
        ),
  );
  // Only an open ask that a child added marks it as waiting on the viewer.
  const askingChildIds = new Set(
    needsYou.query.isPlaceholderData
      ? []
      : needsYou.items.map((item) => item.owner.id),
  );
  const canEdit = detail?.isParticipant === true;
  const hasMemories = Boolean(memoryList?.events.length);
  const origin = conversationOrigin(detail);

  const openTask = (target: ConversationDrawerTarget) => {
    // A phone shows the Task one step deeper in the details sheet.
    if (mobile) return setTask(target);
    // The panel stays beside the drawer. A modal sheet cannot.
    if (!panel) props.onClose();
    props.onOpenSubagent(target);
  };
  // A view whose data is gone, such as Memories that did not load, falls
  // back to details.
  const shown: DetailsView =
    (view === "memories" && !(memoryList && hasMemories)) ||
    (view === "usage" && !props.usage)
      ? "details"
      : view;
  const title = shown === "details" ? "Details" : viewTitles[shown];

  return (
    <DetailsPanel
      back={
        shown === "details"
          ? undefined
          : { label: "Back to details", onBack: () => setView("details") }
      }
      label="Conversation details"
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
        {shown === "agents" ? (
          <ConversationAgents
            all
            askingChildIds={askingChildIds}
            canEdit={canEdit}
            conversationId={props.conversationId}
            events={detail?.events}
            onOpenTask={openTask}
          />
        ) : shown === "todos" ? (
          <ConversationTodoList
            all
            canEdit={canEdit}
            conversationId={props.conversationId}
            needsYouTodoIds={needsYouTodoIds}
          />
        ) : shown === "links" ? (
          <ConversationLinkedWork
            all
            links={props.links}
            repository={props.repository}
          />
        ) : shown === "usage" ? (
          props.usage
        ) : shown === "memories" && memoryList ? (
          <ConversationMemoryEntries
            entries={conversationMemoryEntries(memoryList)}
            onSelect={(entry) => {
              // The transcript sits under a details sheet. Close it first.
              if (!panel) props.onClose();
              props.onSelectMemory(entry);
            }}
          />
        ) : (
          <>
            <div className="grid min-w-0 gap-4">
              <ConversationParticipants
                conversationId={props.conversationId}
                detail={detail}
                participants={props.participants}
                trailing={
                  props.cost ? (
                    // The top padding balances the dotted underline, so
                    // the cost centers with the avatars.
                    <span className="flex shrink-0 pt-px text-xs tabular-nums text-dashboard-text-muted">
                      {props.cost}
                    </span>
                  ) : null
                }
              />
              {origin || detail?.summary || props.context ? (
                <div className="grid min-w-0 gap-2">
                  {origin ? <ConversationOrigin origin={origin} /> : null}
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
            <ConversationInboxItems
              conversationId={props.conversationId}
              highlight={props.highlightReview}
            />
            <ConversationAgents
              askingChildIds={askingChildIds}
              canEdit={canEdit}
              conversationId={props.conversationId}
              events={detail?.events}
              onOpenTask={openTask}
              onShowAll={() => setView("agents")}
            />
            {/* To-dos only inform, so they come after what blocks work. */}
            <ConversationTodoList
              canEdit={canEdit}
              conversationId={props.conversationId}
              needsYouTodoIds={needsYouTodoIds}
              onShowAll={() => setView("todos")}
            />
            <ConversationLinkedWork
              links={props.links}
              onShowAll={() => setView("links")}
              repository={props.repository}
            />
            {hasMemories || props.usage ? (
              <div className="grid min-w-0 gap-3">
                {hasMemories ? (
                  <DetailsHeaderLink
                    count={memoryList?.memories.length}
                    onClick={() => setView("memories")}
                    title="Memories"
                  />
                ) : null}
                {props.usage ? (
                  <DetailsHeaderLink
                    onClick={() => setView("usage")}
                    title="Usage"
                  />
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
      {task ? (
        <ConversationDrawer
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

/** A section title that opens its full view, such as Memories. */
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

type ConversationOriginLink = {
  icon: LucideIcon;
  /** What the link is, for a screen reader, such as "Parent". */
  kind: string;
  label: string;
  to?: string;
};

/**
 * Find where a Conversation came from: the parent of a child Conversation,
 * or the Automation that started it.
 */
function conversationOrigin(
  detail: ConversationDetailReport | undefined,
): ConversationOriginLink | undefined {
  // The last node is this Conversation, so the one before it is the parent.
  const parent = detail?.agentTree?.at(-2);
  if (parent) {
    return {
      icon: CornerLeftUp,
      kind: "Parent",
      label: parent.label,
      to: conversationPath(parent.conversationId),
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

// The panel header starts its title 20px in, and the phone sheet 16px in.
// The body text starts on the same edge.
function bodyInset(panel: boolean) {
  return panel ? "px-5" : "px-4";
}

/** Name where a Conversation came from in one muted line. */
function ConversationOrigin(props: { origin: ConversationOriginLink }) {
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
