// Core's stop when one of its writes fails: the faults hit the app's real
// database, and the test reads only what people see.
import { describe, expect, it } from "vitest";
import { acceptedConversationMessageSchema } from "@/api/schema";
import { useAppContext } from "../fixtures/app-context";
import { failFirstEventInsert } from "../fixtures/event-insert-fault";
import { createEngineFixture } from "../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const testApp = useAppContext();

const conversationPath = (id: string) =>
  `/api/conversations/${encodeURIComponent(id)}`;

async function post(fixture: Fixture, path: string, body: unknown) {
  const response = await fixture.webRequest(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return acceptedConversationMessageSchema.parse(await response.json());
}

/** The Conversation's visible messages and Turn rows, in order. */
async function transcript(fixture: Fixture, conversationId: string) {
  return (await fixture.events(conversationId)).flatMap((event) => {
    if (event.type === "message") {
      return [
        `${String(event.payload["role"])}: ${String(event.payload["text"])}`,
      ];
    }
    if (event.type === "turn_started") return ["turn_started"];
    if (event.type === "turn_completed") {
      return [`turn_completed: ${String(event.payload["outcome"])}`];
    }
    return [];
  });
}

describe("core stop faults", { timeout: 60_000 }, () => {
  // Core cancels in the stop's own commit, so a stop that fails part way
  // leaves the person's message to run, as a failed stop does on main.
  // Before, placement saw the stop and dropped the message unsaved.
  it("runs a waiting message when the stop fails before it cancels", async () => {
    // Injected fault: the stop's write of the stopped Turn's rows fails.
    await failFirstEventInsert(testApp().sql, `new.type = 'turn_started'`);
    const fixture = await createEngineFixture({ engine: "core" });
    fixture.model.reply("FIRST-DONE");
    let conversationId = "";
    let stopError = "";
    // Placement waits until the stop returns, so the message waits at the
    // stop, and the drain then places it after the failed stop.
    await fixture.together(async () => {
      const first = await post(fixture, "/api/conversations", {
        idempotencyKey: "first",
        message: "WEB-FIRST",
        visibility: "private",
      });
      conversationId = first.conversationId;
      await fixture
        .webRequest(`${conversationPath(conversationId)}/stop`, {
          method: "POST",
        })
        .catch((error: unknown) => {
          stopError = String(error);
        });
    });
    await fixture.drain();

    expect(stopError).toContain("returned 500");
    expect(fixture.model.agentPrompts()).toHaveLength(1);
    expect(await transcript(fixture, conversationId)).toEqual([
      "user: WEB-FIRST",
      "turn_started",
      "assistant: FIRST-DONE",
      "turn_completed: success",
    ]);
    const detail = await fixture.webRequest(conversationPath(conversationId), {
      method: "GET",
    });
    expect(((await detail.json()) as { status: unknown }).status).toBe("done");
  });
});
