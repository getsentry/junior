import { useQuery } from "@tanstack/react-query";
import { LockKeyhole } from "lucide-react";
import {
  conversationTodosReportSchema,
  type ConversationTodo,
} from "@sentry/junior/api/schema";

import { getDashboardAgentName } from "../agentName";
import { DisplayText } from "../display-text/DisplayText";
import { revalidatedJsonQuery } from "../revalidation";
import { conversationSideReadQueryKey } from "./conversationSideReads";
import { DetailsGroups, DetailsRow, DetailsRowLine } from "./DetailsList";
import { todoStatusIcons } from "./todoStatusIcons";

/** Load the open To-dos of one Conversation, then every closed one. */
export function useConversationTodos(conversationId: string) {
  return useQuery({
    queryFn: revalidatedJsonQuery(
      conversationTodosReportSchema,
      `/api/conversations/${encodeURIComponent(conversationId)}/todos`,
    ),
    queryKey: conversationSideReadQueryKey(conversationId, "todos"),
    retry: false,
  });
}

const statusLabels: Record<ConversationTodo["status"], string> = {
  open: "Not started",
  in_progress: "In progress",
  done: "Done",
  dropped: "Dropped",
};

/** Name who owns a To-do that Details lists: "You", a person, or the bot. */
function todoOwner(todo: ConversationTodo): string {
  const { assignee } = todo;
  if (assignee.kind !== "user") return getDashboardAgentName();
  if (assignee.viewer) return "You";
  return assignee.name ?? "Person";
}

/**
 * Return the To-dos that Details lists. A To-do for a child agent stays
 * out: Agents shows that child.
 */
export function useListedTodos(conversationId: string): ConversationTodo[] {
  return (useConversationTodos(conversationId).data?.todos ?? []).filter(
    (todo) => todo.assignee.kind !== "agent",
  );
}

/**
 * List every To-do of one Conversation, grouped by status, each with its
 * owner and notes. The agent changes them with its tools, so the list only
 * informs.
 */
export function ConversationTodoList(props: { conversationId: string }) {
  const todos = useListedTodos(props.conversationId);
  return (
    <DetailsGroups
      groups={(["in_progress", "open", "done", "dropped"] as const).map(
        (status) => ({
          label: statusLabels[status],
          rows: todos
            .filter((todo) => todo.status === status)
            .map((todo) => <TodoRow key={todo.id} todo={todo} />),
        }),
      )}
    />
  );
}

function TodoRow(props: { todo: ConversationTodo }) {
  const { todo } = props;
  const Icon = todo.redacted ? LockKeyhole : todoStatusIcons[todo.status];
  return (
    <DetailsRow
      icon={
        <Icon
          aria-label={todo.redacted ? "Private" : statusLabels[todo.status]}
          className="size-4 text-dashboard-text-muted"
          role="img"
        />
      }
      title={todo.title ?? "Private To-do"}
      tooltip={todo.changedBy ? `Changed by ${todo.changedBy}` : undefined}
    >
      <DetailsRowLine>
        {todoOwner(todo)}
        {todo.notes ? (
          <>
            {" · "}
            <DisplayText inline text={todo.notes} />
          </>
        ) : null}
      </DetailsRowLine>
    </DetailsRow>
  );
}
