import { describe, expect, it, vi } from "vitest";
import { acceptedThreadMessageSchema } from "@/api/schema";
import { cancelThreadPendingMessagesResponseSchema } from "@/threads/schema/pending-messages";
import { heldReply, type AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const BOB = "bob@example.com";

async function post(
  fixture: Fixture,
  path: string,
  body: unknown,
  viewerEmail?: string,
) {
  const response = await fixture.webRequest(
    path,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    viewerEmail,
  );
  return acceptedThreadMessageSchema.parse(await response.json());
}

async function joinAs(fixture: Fixture, threadId: string, viewerEmail: string) {
  await fixture.webRequest(
    `/api/threads/${encodeURIComponent(threadId)}/participants/me`,
    { method: "PUT" },
    viewerEmail,
  );
}

const inputParts = ({ content }: AgentPrompt["messages"][number]) =>
  typeof content === "string"
    ? [content]
    : content.flatMap((part) =>
        typeof part["text"] === "string" ? [part["text"]] : [],
      );

async function transcript(fixture: Fixture, threadId: string) {
  return (await fixture.events(threadId)).flatMap((event) => {
    if (event.type === "message") {
      return [
        `${String(event.payload["role"])}: ${String(event.payload["text"])}`,
      ];
    }
    if (event.type === "turn_started" || event.type === "turn_completed") {
      return [event.type];
    }
    return [];
  });
}

describe.each(ENGINES)(
  "dashboard steering on %s",
  { timeout: 60_000 },
  (engine) => {
    async function runningPublicThread() {
      const fixture = await createEngineFixture({ engine });
      const step = heldReply({
        text: "",
        toolCalls: [{ name: "systemTime", arguments: {} }],
      });
      fixture.model.reply(step, "FIRST-DONE", "NEXT-DONE");
      const first = await post(fixture, "/api/threads", {
        idempotencyKey: "first",
        message: "WEB-FIRST",
        visibility: "public",
      });
      await step.requested;
      return {
        fixture,
        conversationId: first.threadId,
        messagesPath: `/api/threads/${encodeURIComponent(first.threadId)}/messages`,
        release: step.release,
      };
    }

    describe("turn-lifecycle:dashboard-author-steers", () => {
      it("joins the author's running Turn as its own message", async () => {
        const { fixture, conversationId, messagesPath, release } =
          await runningPublicThread();
        await post(fixture, messagesPath, {
          idempotencyKey: "steer",
          message: "WEB-STEER",
        });
        release();
        await fixture.drain();

        expect(fixture.model.agentPrompts()).toHaveLength(2);
        expect(await transcript(fixture, conversationId)).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "user: WEB-STEER",
          "assistant: FIRST-DONE",
          "turn_completed",
        ]);
      });

      it("joins two messages of the author's running Turn as two messages", async () => {
        const { fixture, messagesPath, release } = await runningPublicThread();
        for (const key of ["steer-1", "steer-2"]) {
          await post(fixture, messagesPath, {
            idempotencyKey: key,
            message: key.toUpperCase(),
          });
        }
        release();
        await fixture.drain();

        const steered = fixture.model.agentPrompts()[1]!.messages.slice(-2);
        expect(steered.map(inputParts)).toEqual([
          [expect.stringContaining("STEER-1")],
          [expect.stringContaining("STEER-2")],
        ]);
      });
    });

    describe("turn-lifecycle:steer-during-bash", () => {
      const holdCommand =
        "touch /vercel/sandbox/hold; echo up > /vercel/sandbox/started; while [ -f /vercel/sandbox/hold ]; do sleep 0.1; done; echo released";
      const bashCalls = {
        bash: { name: "bash", arguments: { command: holdCommand } },
        codemode: {
          name: "codemode",
          arguments: {
            code: `return await tools.bash({ command: ${JSON.stringify(holdCommand)} });`,
          },
        },
      };

      async function runningBash(
        fixture: Fixture,
        call: keyof typeof bashCalls = "bash",
      ) {
        fixture.model.reply(
          { text: "", toolCalls: [bashCalls[call]] },
          "FIRST-DONE",
        );
        const first = await post(fixture, "/api/threads", {
          idempotencyKey: "first",
          message: "WEB-FIRST",
          visibility: "public",
        });
        await vi.waitFor(
          async () => {
            expect(
              String(await fixture.sandbox.readFile("/vercel/sandbox/started")),
            ).toBe("up\n");
          },
          { timeout: 10_000, interval: 50 },
        );
        return `/api/threads/${encodeURIComponent(first.threadId)}`;
      }

      it.each(["bash", "codemode"] as const)(
        "stops a running bash command from %s when the author steers, and gives the model the message next",
        async (call) => {
          const fixture = await createEngineFixture({ engine });
          const threadPath = await runningBash(fixture, call);
          await post(fixture, `${threadPath}/messages`, {
            idempotencyKey: "steer",
            message: "WEB-STEER",
          });
          await fixture.drain();
          await fixture.sandbox.removePath("/vercel/sandbox/hold");

          const prompts = fixture.model.agentPrompts();
          expect(prompts).toHaveLength(2);
          const [result, steer] = prompts[1]!.messages.slice(-2);
          expect(JSON.stringify(result)).toContain(
            "Command stopped because a new message arrived",
          );
          expect(inputParts(steer!)).toEqual([
            expect.stringContaining("WEB-STEER"),
          ]);
        },
      );

      it("keeps a bash command running for a message that waits for its own Turn", async () => {
        const fixture = await createEngineFixture({ engine });
        const threadPath = await runningBash(fixture);
        const threadId = decodeURIComponent(threadPath.split("/").at(-1)!);
        await joinAs(fixture, threadId, BOB);
        fixture.model.reply("BOB-DONE");
        await post(
          fixture,
          `${threadPath}/messages`,
          { idempotencyKey: "bob", message: "WEB-BOB" },
          BOB,
        );
        await new Promise((resolve) => setTimeout(resolve, 2_500));
        expect(fixture.model.agentPrompts()).toHaveLength(1);
        await fixture.sandbox.removePath("/vercel/sandbox/hold");
        await fixture.drain();

        const [, second] = fixture.model.agentPrompts();
        expect(JSON.stringify(second!.messages.at(-1))).toContain("released");
      });
    });

    describe("turn-lifecycle:cancel-queued", () => {
      it("drops a message that waits for its own Turn, and runs no Turn for it", async () => {
        const { fixture, conversationId, messagesPath, release } =
          await runningPublicThread();
        await joinAs(fixture, conversationId, BOB);
        const bob = await post(
          fixture,
          messagesPath,
          { idempotencyKey: "bob", message: "WEB-BOB" },
          BOB,
        );
        const cancelled = cancelThreadPendingMessagesResponseSchema.parse(
          await (
            await fixture.webRequest(
              `/api/threads/${encodeURIComponent(conversationId)}/queued-messages`,
              {
                method: "DELETE",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ inboundMessageIds: [bob.messageId] }),
              },
              BOB,
            )
          ).json(),
        );
        release();
        await fixture.drain();

        expect(cancelled.cancelledInboundMessageIds).toEqual([bob.messageId]);
        expect(fixture.model.agentPrompts()).toHaveLength(2);
        expect(await transcript(fixture, conversationId)).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "assistant: FIRST-DONE",
          "turn_completed",
        ]);
      });
    });

    describe("turn-lifecycle:dashboard-other-participant-waits", () => {
      it("runs another participant's message in its own Turn after", async () => {
        const { fixture, conversationId, messagesPath, release } =
          await runningPublicThread();
        await joinAs(fixture, conversationId, BOB);
        await post(
          fixture,
          messagesPath,
          { idempotencyKey: "bob", message: "WEB-BOB" },
          BOB,
        );
        release();
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(3);
        expect(JSON.stringify(prompts.slice(0, 2))).not.toContain("WEB-BOB");
        expect(JSON.stringify(prompts[2])).toContain("FIRST-DONE");
        expect(await transcript(fixture, conversationId)).toEqual([
          "user: WEB-FIRST",
          "turn_started",
          "assistant: FIRST-DONE",
          "turn_completed",
          "user: WEB-BOB",
          "turn_started",
          "assistant: NEXT-DONE",
          "turn_completed",
        ]);
      });
    });

    describe("turn-lifecycle:dashboard-batch-same-owner", () => {
      it("answers one participant's waiting messages in one Turn", async () => {
        const { fixture, conversationId, messagesPath, release } =
          await runningPublicThread();
        await joinAs(fixture, conversationId, BOB);
        for (const [key, message] of [
          ["bob-1", "WEB-BOB-1"],
          ["bob-2", "WEB-BOB-2"],
        ]) {
          await post(
            fixture,
            messagesPath,
            { idempotencyKey: key, message },
            BOB,
          );
        }
        release();
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(3);
        expect(inputParts(prompts[2]!.messages.at(-1)!)).toEqual([
          expect.stringContaining("WEB-BOB-1"),
          expect.stringContaining("WEB-BOB-2"),
        ]);
        const events = await transcript(fixture, conversationId);
        expect(events.filter((event) => event === "turn_started")).toHaveLength(
          2,
        );
        expect(
          events.filter((event) => event.startsWith("assistant:")),
        ).toEqual(["assistant: FIRST-DONE", "assistant: NEXT-DONE"]);
      });
    });
  },
);
