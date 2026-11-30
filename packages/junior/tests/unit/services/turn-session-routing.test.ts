import { getAppContext } from "@/app/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Destination, Location } from "@sentry/junior-plugin-api";
import type {
  Conversation,
  ConversationStore,
} from "@/chat/conversations/store";
import { createOrGetDispatch } from "@/chat/agent-dispatch/store";
import {
  resolveConversationRouting,
  resolveTurnResumeRouting,
  resolveTurnSessionRouting,
} from "@/chat/services/turn-session-routing";
import type { SessionSource } from "@/chat/source";
import { disconnectStateAdapter } from "@/chat/state/adapter";
import { useAppContext } from "../../fixtures/app-context";

useAppContext();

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

function conversation(args: {
  conversationId?: string;
  destination?: Destination;
  parentConversationId?: string;
  location?: Location;
  sessionSource?: SessionSource;
}): Conversation {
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

function conversationStore(
  overrides: Partial<ConversationStore> = {},
): ConversationStore {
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
    const store = conversationStore({
      get: vi.fn(async () =>
        conversation({
          destination: DESTINATION,
          sessionSource: SOURCE,
        }),
      ),
    });

    await expect(
      resolveTurnSessionRouting(getAppContext(), {
        conversationId: "slack:C123:1712345.0001",
        conversationStore: store,
      }),
    ).resolves.toEqual({
      destination: DESTINATION,
      source: SOURCE,
    });
  });

  it("rejects a conversation without durable routing metadata", async () => {
    const store = conversationStore({
      get: vi.fn(async () => conversation({})),
    });

    await expect(
      resolveTurnSessionRouting(getAppContext(), {
        conversationId: "slack:C123:1712345.0001",
        conversationStore: store,
      }),
    ).rejects.toThrow(
      "Conversation slack:C123:1712345.0001 is missing durable routing metadata",
    );
  });
});

describe("resolveTurnResumeRouting", () => {
  afterEach(async () => {
    await disconnectStateAdapter();
  });

  it("rejects a dispatch that belongs to another conversation", async () => {
    const { record: dispatch } = await createOrGetDispatch(getAppContext(), {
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
      resolveTurnResumeRouting(getAppContext(), {
        conversationId: "agent-dispatch:other",
        conversationStore: conversationStore(),
        dispatchId: dispatch.id,
      }),
    ).rejects.toThrow(
      `Dispatch ${dispatch.id} belongs to agent-dispatch:${dispatch.id}, not agent-dispatch:other`,
    );
  });
});

describe("resolveConversationRouting", () => {
  it("uses parent destination and session for children without destination", async () => {
    const store = conversationStore({
      get: vi.fn(async ({ conversationId }) => {
        if (conversationId === "agent:child") {
          return conversation({
            conversationId: "agent:child",
            parentConversationId: "slack:C123:1712345.0001",
          });
        }
        if (conversationId === "slack:C123:1712345.0001") {
          return conversation({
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
      resolveConversationRouting(getAppContext(), {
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
    const store = conversationStore({
      get: vi.fn(async () =>
        conversation({
          destination: DESTINATION,
        }),
      ),
    });

    await expect(
      resolveConversationRouting(getAppContext(), {
        conversationId: "slack:C123:1712345.0001",
        conversationStore: store,
      }),
    ).resolves.toEqual({
      destination: DESTINATION,
    });
  });

  it("keeps a stored slack session without inventing missing threadTs", async () => {
    const store = conversationStore({
      get: vi.fn(async () =>
        conversation({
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
      resolveConversationRouting(getAppContext(), {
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
    const store = conversationStore({
      get: vi.fn(async () =>
        conversation({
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
      resolveConversationRouting(getAppContext(), {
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
    const store = conversationStore({
      get: vi.fn(async () =>
        conversation({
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
      resolveConversationRouting(getAppContext(), {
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
    const store = conversationStore({
      get: vi.fn(async ({ conversationId }) => {
        if (conversationId === "agent:child") {
          return conversation({
            conversationId: "agent:child",
            parentConversationId: "agent-dispatch:task",
          });
        }
        if (conversationId === "agent-dispatch:task") {
          return conversation({ conversationId: "agent-dispatch:task" });
        }
        return undefined;
      }),
    });

    await expect(
      resolveConversationRouting(getAppContext(), {
        conversationId: "agent:child",
        conversationStore: store,
      }),
    ).resolves.toBeUndefined();
  });
});
