// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type {
  ConversationReportEvent,
  ConversationReportEventData,
} from "@sentry/junior/api/schema";

import { conversationDetailQueryKey } from "../src/client/conversations/queries";
import {
  ConversationDrawer,
  type ConversationDrawerTarget,
} from "../src/client/conversations/ConversationDrawer";
import type { ConversationTranscript } from "../src/client/types";
import { renderInDocument, waitForElement } from "./render-in-document";

const client = new QueryClient();

// The dashboard API. An open drawer reads its Conversation again, and the
// shell reads the viewer and config, which these drawers do not need.
const server = setupServer(
  http.get("*/api/me", () => new HttpResponse(null, { status: 503 })),
  http.get("*/api/config", () => new HttpResponse(null, { status: 503 })),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  client.clear();
});
afterAll(() => server.close());

/** Answer a Conversation read with the status the test names. */
function serveConversation(conversationId: string, status: 304 | 503): void {
  server.use(
    http.get(
      `*/api/conversations/${conversationId}`,
      () => new HttpResponse(null, { status }),
    ),
  );
}

// happy-dom has no layout or stylesheet. Give the drawer the two facts that
// its virtual transcript reads in a browser: which element scrolls, and how
// tall the viewport is.
beforeEach(() => {
  const style = document.createElement("style");
  style.textContent = ".overflow-auto { overflow-y: auto; }";
  document.head.append(style);
  const clientHeight = vi
    .spyOn(HTMLElement.prototype, "clientHeight", "get")
    .mockReturnValue(800);
  return () => {
    clientHeight.mockRestore();
    style.remove();
  };
});

/**
 * Open a drawer like the dashboard does, wait until no read is in flight,
 * and return the open drawer's markup.
 */
async function openDrawer(
  queryClient: QueryClient,
  node: ReactNode,
): Promise<string> {
  await renderInDocument(node);
  const drawer = await waitForElement('[role="dialog"]');
  await vi.waitFor(() => {
    if (queryClient.isFetching() > 0) {
      throw new Error("A dashboard read is still in flight");
    }
  });
  return drawer.outerHTML;
}

function event(
  seq: number,
  data: ConversationReportEventData,
  createdAt = `2026-01-01T00:00:${String(seq).padStart(2, "0")}.000Z`,
  mentions?: ConversationReportEvent["mentions"],
): ConversationReportEvent {
  return { seq, createdAt, data, ...(mentions ? { mentions } : undefined) };
}

function conversation(
  events: ConversationReportEvent[],
  overrides: Partial<ConversationTranscript> = {},
): ConversationTranscript {
  return {
    kind: "thread",
    conversationId: "conversation-1",
    cumulativeDurationMs: 3_000,
    displayTitle: "Conversation",
    eventHistory: { status: "available" },
    events,
    generatedAt: "2026-01-01T00:01:00.000Z",
    isParticipant: false,
    lastProgressAt: "2026-01-01T00:00:10.000Z",
    lastSeenAt: "2026-01-01T00:00:10.000Z",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "done",
    turnActive: false,
    surface: "internal",
    ...overrides,
  };
}

function conversationQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { refetchOnMount: false, retry: false, retryOnMount: false },
    },
  });
}

describe("ConversationDrawer", () => {
  it("loads child drawers from the ordinary conversation query", async () => {
    const child = conversation(
      [
        event(0, {
          type: "message",
          messageId: "child-answer",
          role: "assistant",
          text: "child detail answer",
        }),
      ],
      { conversationId: "child-1", displayTitle: "Advisor review" },
    );
    client.setQueryData(conversationDetailQueryKey("child-1"), child);
    const target: ConversationDrawerTarget = {
      conversationId: "child-1",
      status: "completed",
    };

    serveConversation("child-1", 304);
    const html = await openDrawer(
      client,
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ConversationDrawer icon={null} target={target} onClose={() => {}} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(html).toContain("Advisor review");
    expect(html).toContain("child detail answer");
    expect(html).toContain("/conversations/child-1");
    expect(html).toContain("Open conversation");
    expect(html).toContain('aria-label="Search transcript"');
    expect(html).toContain('aria-label="Conversation"');
    expect(html).toContain('aria-label="Event log"');
  });

  it("keeps the terminal parent error when child detail says idle", async () => {
    const child = conversation([], {
      conversationId: "child-1",
      displayTitle: "Advisor review",
      status: "done",
    });
    client.setQueryData(conversationDetailQueryKey("child-1"), child);
    const target: ConversationDrawerTarget = {
      conversationId: "child-1",
      status: "error",
    };

    serveConversation("child-1", 304);
    const html = await openDrawer(
      client,
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ConversationDrawer icon={null} target={target} onClose={() => {}} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(html).toContain(">error</span>");
    expect(html).not.toContain(">completed</span>");
  });

  it("shows the child's own status when the parent's end event is missing", async () => {
    const child = conversation([], {
      conversationId: "child-1",
      displayTitle: "Advisor review",
      status: "done",
    });
    client.setQueryData(conversationDetailQueryKey("child-1"), child);
    serveConversation("child-1", 304);
    const drawerHtml = await openDrawer(
      client,
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ConversationDrawer
            icon={null}
            target={{
              conversationId: "child-1",
              status: "running",
            }}
            onClose={() => {}}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(drawerHtml).toContain(">done</span>");
    expect(drawerHtml).not.toContain(">running</span>");
    expect(drawerHtml).toContain("Open conversation");
  });

  it("announces child conversation load failures with an error tone", async () => {
    const errorClient = new QueryClient({
      defaultOptions: {
        queries: { refetchOnMount: false, retry: false, retryOnMount: false },
      },
    });
    const error = new Error("unavailable");
    errorClient.getQueryCache().build(
      errorClient,
      { queryKey: conversationDetailQueryKey("child-error") },
      {
        data: undefined,
        dataUpdateCount: 0,
        dataUpdatedAt: 0,
        error,
        errorUpdateCount: 1,
        errorUpdatedAt: Date.now(),
        fetchFailureCount: 1,
        fetchFailureReason: error,
        fetchMeta: null,
        fetchStatus: "idle",
        isInvalidated: false,
        status: "error",
      },
    );
    const target: ConversationDrawerTarget = {
      conversationId: "child-error",
      status: "error",
    };

    serveConversation("child-error", 503);
    const html = await openDrawer(
      errorClient,
      <MemoryRouter>
        <QueryClientProvider client={errorClient}>
          <ConversationDrawer icon={null} target={target} onClose={() => {}} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(html).toContain("Conversation failed to load.");
    expect(html).toContain('role="alert"');
  });

  it("keeps a cached child transcript visible after a refresh failure", async () => {
    const staleClient = conversationQueryClient();
    const staleDetail = conversation(
      [
        event(0, {
          type: "message",
          messageId: "cached-child-answer",
          role: "assistant",
          text: "cached child answer",
        }),
      ],
      { conversationId: "child-stale", status: "working" },
    );
    staleClient.setQueryData(
      conversationDetailQueryKey("child-stale"),
      staleDetail,
    );
    const staleQuery = staleClient.getQueryCache().find({
      queryKey: conversationDetailQueryKey("child-stale"),
    });
    staleQuery?.setState({
      ...staleQuery.state,
      error: new Error("refresh failed"),
      errorUpdatedAt: Date.now(),
      fetchStatus: "idle",
      status: "error",
    });
    const target: ConversationDrawerTarget = {
      conversationId: "child-stale",
      status: "running",
    };

    serveConversation("child-stale", 503);
    const html = await openDrawer(
      staleClient,
      <MemoryRouter>
        <QueryClientProvider client={staleClient}>
          <ConversationDrawer icon={null} target={target} onClose={() => {}} />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    expect(html).toContain("cached child answer");
    expect(html).not.toContain("Conversation failed to load.");
  });
});
