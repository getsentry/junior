import type {
  ThreadTodo,
  ThreadTodosReport,
  SearchTodo,
} from "@sentry/junior/api/schema";
import {
  ACTIVE_THREAD_ID,
  DASHBOARD_QA_ROOT_THREAD_ID,
  DASHBOARD_QA_PLAN_ID,
  readMockThreadDetail,
} from "./fixtures";

const MINUTE_MS = 60_000;

function iso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

const mockTodoStatuses = new Map<string, ThreadTodo["status"]>();

export function resetMockTodos(): void {
  mockTodoStatuses.clear();
}

const MOCK_TODOS: Record<string, () => ThreadTodo[]> = {
  [ACTIVE_THREAD_ID]: () => [
    {
      id: 11,
      title: "Find the slow checkout span",
      status: "in_progress",
      assignee: { kind: "self" },
      updatedAt: iso(-3 * MINUTE_MS),
    },
    {
      id: 12,
      title: "Compare p95 with last week",
      notes: "Use the same region filter as the alert.",
      status: "in_progress",
      assignee: {
        kind: "agent",
        threadId: "junior:local:checkout-latency:latency-sleuth",
        name: "latency-sleuth",
      },
      updatedAt: iso(-5 * MINUTE_MS),
    },
    {
      id: 13,
      title: "Confirm the rollback window",
      notes: "Check the deploy calendar before the next release.",
      status: "open",
      assignee: { kind: "user", name: "Morgan Lee", viewer: true },
      updatedAt: iso(-6 * MINUTE_MS),
    },
    {
      id: 10,
      title: "Pull the checkout traces",
      status: "done",
      assignee: { kind: "self" },
      updatedAt: iso(-9 * MINUTE_MS),
    },
  ],
  [DASHBOARD_QA_ROOT_THREAD_ID]: () => [
    {
      id: 41,
      title: "Fix the failing dashboard checks",
      status: "in_progress",
      assignee: { kind: "self" },
      updatedAt: iso(-12 * MINUTE_MS),
    },
    {
      id: 42,
      title: "Review the dashboard plan before editing",
      notes: "Check the empty states and the dark theme too.",
      status: "in_progress",
      assignee: {
        kind: "agent",
        threadId: DASHBOARD_QA_PLAN_ID,
        name: "planner",
      },
      updatedAt: iso(-20 * MINUTE_MS),
    },
    {
      id: 43,
      title: "Approve the preview deploy",
      status: "open",
      assignee: { kind: "user", name: "Morgan Lee", viewer: true },
      updatedAt: iso(-25 * MINUTE_MS),
    },
    {
      id: 44,
      status: "open",
      assignee: { kind: "self" },
      redacted: true,
      updatedAt: iso(-30 * MINUTE_MS),
    },
    {
      id: 40,
      title: "Read the review feedback",
      status: "done",
      assignee: { kind: "self" },
      changedBy: "Morgan Lee",
      updatedAt: iso(-40 * MINUTE_MS),
    },
    {
      id: 39,
      title: "Port the old dashboard theme",
      status: "dropped",
      assignee: { kind: "self" },
      updatedAt: iso(-45 * MINUTE_MS),
    },
  ],
};

export function readMockThreadTodos(
  threadId: string,
): ThreadTodosReport | undefined {
  if (!readMockThreadDetail(threadId)) return undefined;
  const todos = MOCK_TODOS[threadId]?.() ?? [];
  return {
    threadId,
    todos: todos.map((todo) => ({
      ...todo,
      status: mockTodoStatuses.get(`${threadId}:${todo.id}`) ?? todo.status,
    })),
  };
}

export function readMockSearchTodos(): SearchTodo[] {
  return Object.keys(MOCK_TODOS).flatMap((threadId) =>
    (readMockThreadTodos(threadId)?.todos ?? []).flatMap(
      ({ id, status, title }) =>
        title === undefined ? [] : [{ threadId, id, status, title }],
    ),
  );
}

export function setMockTodoStatus(
  threadId: string,
  todoId: number,
  status: ThreadTodo["status"],
): void {
  mockTodoStatuses.set(`${threadId}:${todoId}`, status);
}
