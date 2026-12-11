import { describe, expect, it, vi } from "vitest";
import type { Destination, Location } from "@sentry/junior-plugin-api";
import type { Thread, ThreadStore } from "@/threads/store";
import { createOrGetDispatch } from "@/chat/agent-dispatch/store";
import {
  resolveThreadRouting,
  resolveTurnResumeRouting,
  resolveTurnSessionRouting,
} from "@/chat/services/turn-session-routing";
import type { SessionSource } from "@/chat/source";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

vi.hoisted(() => {
  process.env["JUNIOR_STATE_ADAPTER"] = "memory";
});

const DESTINATION = {
  platform: "slack",
  teamId: "T123",
  channelId: "C123",
} as const satisfies Destination;

const SOURCE = {
  kind: "slack",
  teamId: "T123",
  channelId: "C123",
  threadTs: "1712345.0001",
  visibility: "private",
} as const satisfies SessionSource;

function thread(args: {
  conversationId?: string;
  destination?: Destination;
  parentConversationId?: string;
  location?: Location;
  sessionSource?: SessionSource;
}): Thread {
  return {
    conversationId: args.conversationId ?? "slack:C123:1712345.0001",
    createdAtMs: 1,
    kind: args.parentConversationId ? "task" : "thread",
    lastActivityAtMs: 1,
    updatedAtMs: 1,
    schemaVersion: 1,
    execution: { status: "paused" },
    ...(args.destination ? { destination: args.destination } : undefined),
    ...(args.parentConversationId
      ? { parentConversationId: args.parentConversationId }
      : undefined),
    ...(args.location ? { location: args.location } : undefined),
    ...(args.sessionSource ? { sessionSource: args.sessionSource } : undefined),
  };
}

function threadStore(overrides: Partial<ThreadStore> = {}): ThreadStore {
  return {
    createChild: vi.fn(),
    get: vi.fn(async () => undefined),
    getConversationIdByProviderConversation: vi.fn(async () => undefined),
    bindProviderConversation: vi.fn(),
    claimProviderConversation: vi.fn(),
    getDestinationVisibility: vi.fn(async () => undefined),
    recordDestinationVisibility: vi.fn(),
    getRunMetrics: vi.fn(async () => undefined),
    findSlackDestinationByName: vi.fn(async () => undefined),
    recordActivity: vi.fn(),
    recordExecution: vi.fn(),
    failLostExecution: vi.fn(),
    listByActivity: vi.fn(),
    ...overrides,
  };
}

describe("resolveTurnSessionRouting", () => {
  it("loads destination and session source from sql", async () => {
    const store = threadStore({
      get: vi.fn(async () =>
        thread({
          destination: DESTINATION,
          sessionSource: SOURCE,
        }),
      ),
    });

    await expect(
      resolveTurnSessionRouting(testApp(), {
        conversationId: "slack:C123:1712345.0001",
        conversationStore: store,
      }),
    ).resolves.toEqual({
      destination: DESTINATION,
      source: SOURCE,
    });
  });

  it("rejects a conversation without durable routing metadata", async () => {
    const store = threadStore({
      get: vi.fn(async () => thread({})),
    });

    await expect(
      resolveTurnSessionRouting(testApp(), {
        conversationId: "slack:C123:1712345.0001",
        conversationStore: store,
      }),
    ).rejects.toThrow(
      "Conversation slack:C123:1712345.0001 is missing durable routing metadata",
    );
  });
});

describe("resolveTurnResumeRouting", () => {
  it("rejects a dispatch that belongs to another conversation", async () => {
    const { record: dispatch } = await createOrGetDispatch(testApp(), {
      nowMs: Date.now(),
      options: {
        destination: DESTINATION,
        destinationVisibility: "private",
        idempotencyKey: "other-conversation",
        input: "Post the scheduled digest.",
        source: { kind: "scheduled_automation" },
      },
      plugin: "scheduler",
    });

    await expect(
      resolveTurnResumeRouting(testApp(), {
        conversationId: "agent-dispatch:other",
        conversationStore: threadStore(),
        dispatchId: dispatch.id,
      }),
    ).rejects.toThrow(
      `Dispatch ${dispatch.id} belongs to agent-dispatch:${dispatch.id}, not agent-dispatch:other`,
    );
  });
});

describe("resolveConversationRouting", () => {
  it("uses parent destination and session for children without destination", async () => {
    const store = threadStore({
      get: vi.fn(async ({ conversationId }) => {
        if (conversationId === "agent:child") {
          return thread({
            conversationId: "agent:child",
            parentConversationId: "slack:C123:1712345.0001",
          });
        }
        if (conversationId === "slack:C123:1712345.0001") {
          return thread({
            destination: DESTINATION,
            location: {
              id: "location-123",
              provider: "slack",
              teamId: "T123",
              channelId: "C123",
              threadTs: "1712345.0001",
            },
            sessionSource: SOURCE,
          });
        }
        return undefined;
      }),
    });

    await expect(
      resolveThreadRouting(testApp(), {
        conversationId: "agent:child",
        conversationStore: store,
      }),
    ).resolves.toEqual({
      destination: DESTINATION,
      location: {
        id: "location-123",
        provider: "slack",
        teamId: "T123",
        channelId: "C123",
        threadTs: "1712345.0001",
      },
      source: SOURCE,
    });
  });

  it("keeps a slack destination without inventing threadTs from the conversation id", async () => {
    const store = threadStore({
      get: vi.fn(async () =>
        thread({
          destination: DESTINATION,
        }),
      ),
    });

    await expect(
      resolveThreadRouting(testApp(), {
        conversationId: "slack:C123:1712345.0001",
        conversationStore: store,
      }),
    ).resolves.toEqual({
      destination: DESTINATION,
    });
  });

  it("keeps a stored slack session without inventing missing threadTs", async () => {
    const store = threadStore({
      get: vi.fn(async () =>
        thread({
          conversationId: "opaque-root",
          destination: DESTINATION,
          sessionSource: {
            kind: "slack",
            teamId: "T123",
            channelId: "C123",
            visibility: "public",
          },
        }),
      ),
    });

    await expect(
      resolveThreadRouting(testApp(), {
        conversationId: "opaque-root",
        conversationStore: store,
      }),
    ).resolves.toEqual({
      destination: DESTINATION,
      source: {
        kind: "slack",
        teamId: "T123",
        channelId: "C123",
        visibility: "public",
      },
    });
  });

  it("returns local destination and stored session source as-is", async () => {
    const store = threadStore({
      get: vi.fn(async () =>
        thread({
          conversationId: "local:web:abc",
          destination: {
            platform: "local",
            conversationId: "local:web:abc",
          },
          sessionSource: {
            kind: "local",
            visibility: "private",
            conversationId: "local:web:abc",
          },
        }),
      ),
    });

    await expect(
      resolveThreadRouting(testApp(), {
        conversationId: "local:web:abc",
        conversationStore: store,
      }),
    ).resolves.toEqual({
      destination: {
        platform: "local",
        conversationId: "local:web:abc",
      },
      source: {
        kind: "local",
        visibility: "private",
        conversationId: "local:web:abc",
      },
    });
  });

  it("keeps a web session source on a local destination", async () => {
    const store = threadStore({
      get: vi.fn(async () =>
        thread({
          conversationId: "local:web:dashboard",
          destination: {
            platform: "local",
            conversationId: "local:web:dashboard",
          },
          sessionSource: {
            kind: "web",
            visibility: "public",
            conversationId: "local:web:dashboard",
          },
        }),
      ),
    });

    await expect(
      resolveThreadRouting(testApp(), {
        conversationId: "local:web:dashboard",
        conversationStore: store,
      }),
    ).resolves.toEqual({
      destination: {
        platform: "local",
        conversationId: "local:web:dashboard",
      },
      source: {
        kind: "web",
        visibility: "public",
        conversationId: "local:web:dashboard",
      },
    });
  });

  it("returns undefined when no destination can be resolved", async () => {
    const store = threadStore({
      get: vi.fn(async ({ conversationId }) => {
        if (conversationId === "agent:child") {
          return thread({
            conversationId: "agent:child",
            parentConversationId: "agent-dispatch:task",
          });
        }
        if (conversationId === "agent-dispatch:task") {
          return thread({ conversationId: "agent-dispatch:task" });
        }
        return undefined;
      }),
    });

    await expect(
      resolveThreadRouting(testApp(), {
        conversationId: "agent:child",
        conversationStore: store,
      }),
    ).resolves.toBeUndefined();
  });
});
