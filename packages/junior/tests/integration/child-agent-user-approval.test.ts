import { describe, expect, it } from "vitest";
import { readRootThread } from "@/chat/child-agents/root-thread";
import { webActorFromUser } from "@/threads/web-input";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import {
  resolveActorIdentityId,
  SYSTEM_IDENTITY_ID,
} from "@/chat/identities/actor";
import {
  prepareSlackParentThread,
  slackSpawnInput,
  slackParentThreadId,
} from "../fixtures/child-agents";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const user = slackSpawnInput.actor;
let messageCount = 0;

async function recordRootMessage(
  conversationId: string,
  message: {
    author?: { isBot?: boolean; userId: string };
    authorIdentityId?: string | undefined;
    eventType?: string;
    messageId?: string;
    noAuthorIdentity?: boolean;
    role: "user" | "assistant";
    source?: "web";
    text: string;
    untrusted?: boolean;
  },
): Promise<void> {
  messageCount += 1;
  const messageId = message.messageId ?? `root-message-${messageCount}`;
  const authorIdentityId =
    message.authorIdentityId ??
    (message.author &&
    !message.author.isBot &&
    !message.eventType &&
    !message.noAuthorIdentity
      ? await resolveActorIdentityId(testApp(), testApp().sql, {
          platform: "slack",
          teamId: user.teamId,
          userId: message.author.userId,
        })
      : undefined);
  const meta = {
    ...(message.author ? { author: message.author } : undefined),
    ...(message.eventType ? { eventType: message.eventType } : undefined),
    ...(message.source ? { source: message.source } : undefined),
    ...(message.role === "user" && !message.untrusted
      ? { trustedAuthor: true }
      : undefined),
  };
  await testApp().stores.events.append(conversationId, [
    {
      idempotencyKey: `message:${messageId}`,
      data: {
        type: "message",
        messageId,
        role: message.role,
        text: message.text,
        ...(authorIdentityId ? { authorIdentityId } : undefined),
        ...(Object.keys(meta).length > 0 ? { meta } : undefined),
      },
      createdAtMs: 1_000 + messageCount,
    },
  ]);
}

describe("user approval for child agents", () => {
  it("reads an Inbox answer as the user only when its web Identity links to the user's User", async () => {
    const { fixture } = await prepareSlackParentThread(testApp());
    try {
      await resolveActorIdentityId(testApp(), testApp().sql, {
        ...user,
        email: "maya@example.com",
      });
      const deskAnswer = async (email: string, text: string) => {
        const viewer = await resolveViewerUser(testApp(), email);
        if (!viewer) throw new Error(`missing viewer for ${email}`);
        const actor = webActorFromUser(viewer);
        await recordRootMessage(slackParentThreadId, {
          author: { userId: actor.userId },
          authorIdentityId: await resolveActorIdentityId(
            testApp(),
            testApp().sql,
            actor,
          ),
          role: "user",
          source: "web",
          text,
        });
      };
      await deskAnswer(
        "maya@example.com",
        "Approve: delete evt_nightly_digest",
      );
      await deskAnswer("sam@example.com", "Approve: delete every automation");

      await expect(
        readRootThread(testApp(), {
          actor: user,
          conversationId: slackParentThreadId,
        }),
      ).resolves.toEqual({
        messages: [
          { author: "user", text: "Approve: delete evt_nightly_digest" },
          { author: "other person", text: "Approve: delete every automation" },
        ],
        truncated: false,
      });
    } finally {
      await fixture.close();
    }
  });

  it("reads the local CLI person's messages as the user, because local messages use the system Identity", async () => {
    const { conversationStore, fixture } =
      await prepareSlackParentThread(testApp());
    try {
      const localConversationId = "local:test:cli-root";
      await conversationStore.recordActivity({
        conversationId: localConversationId,
        destination: { platform: "local", conversationId: localConversationId },
        nowMs: 1_000,
        source: "local",
      });
      await recordRootMessage(localConversationId, {
        author: { userId: "local-cli" },
        authorIdentityId: SYSTEM_IDENTITY_ID,
        role: "user",
        text: "Delete preview-42.",
      });
      const localActor = { platform: "local", userId: "local-cli" } as const;
      await expect(
        readRootThread(testApp(), {
          actor: localActor,
          conversationId: localConversationId,
        }),
      ).resolves.toMatchObject({
        messages: [{ author: "user", text: "Delete preview-42." }],
      });
      await expect(
        readRootThread(testApp(), {
          actor: user,
          conversationId: localConversationId,
        }),
      ).resolves.toMatchObject({
        messages: [{ author: "other person", text: "Delete preview-42." }],
      });
    } finally {
      await fixture.close();
    }
  });

  it("keeps the opening request first and a later revocation in place when older context is cut", async () => {
    const { fixture } = await prepareSlackParentThread(testApp());
    try {
      await recordRootMessage(slackParentThreadId, {
        author: { userId: user.userId },
        messageId: "old-approval",
        role: "user",
        text: "Unpublish abc.png.",
      });
      for (let step = 1; step <= 40; step += 1) {
        await recordRootMessage(slackParentThreadId, {
          role: "assistant",
          text: `Step ${step}.`,
        });
      }
      await recordRootMessage(slackParentThreadId, {
        author: { userId: user.userId },
        role: "user",
        text: "Stop. Don't unpublish anything.",
      });
      for (let step = 41; step <= 70; step += 1) {
        await recordRootMessage(slackParentThreadId, {
          role: "assistant",
          text: `Step ${step}.`,
        });
      }
      await testApp().stores.events.append(slackParentThreadId, [
        {
          idempotencyKey: "message:old-approval:update:1",
          data: {
            type: "message_updated",
            messageId: "old-approval",
            role: "user",
            text: "Unpublish abc.png and def.png.",
            meta: { author: { userId: user.userId } },
          },
          createdAtMs: 9_000,
        },
      ]);
      const read = await readRootThread(testApp(), {
        actor: user,
        conversationId: slackParentThreadId,
      });
      const gap = {
        author: "system",
        text: expect.stringMatching(/^\[\d+ messages are not shown here\./),
      };
      expect(read.messages).toEqual([
        { author: "user", text: "Unpublish abc.png and def.png." },
        gap,
        { author: "user", text: "Stop. Don't unpublish anything." },
        gap,
        ...Array.from({ length: 16 }, (_, index) => ({
          author: "assistant",
          text: `Step ${55 + index}.`,
        })),
      ]);
      expect(read.truncated).toBe(true);
    } finally {
      await fixture.close();
    }
  });
});
