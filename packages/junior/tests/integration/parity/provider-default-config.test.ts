// An explicit request that sets a provider default, on each engine: Junior
// sets it and answers with a fixed reply before any agent Turn, titles the
// thread, and a later Turn in the thread sees both Messages. A redelivered
// request changes nothing.
import { describe, expect, it, vi } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const REQUEST = "set the default repo to getsentry/junior";
const ANSWER = "Default GitHub repo set to `getsentry/junior`.";

describe.each(ENGINES)(
  "provider default on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("delivery:provider-default-config-reply", () => {
      it("answers with no agent Turn, and a later Turn sees the request and the answer", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("Done.");

        await fixture.mention({ text: REQUEST, ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.model.agentPrompts()).toHaveLength(0);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([ANSWER]);
        // As after a Turn, the thread gets its title from the request.
        const conversationId = fixture.conversationId(THREAD_TS);
        await expect(
          fixture.conversationMetadata(conversationId),
        ).resolves.toMatchObject({ title: expect.any(String) });
        // Junior is in the thread, so a reply with no mention reaches it.
        await expect(fixture.state.isSubscribed(conversationId)).resolves.toBe(
          true,
        );

        await fixture.mention({
          text: "Thanks. What did I set?",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(1);
        const text = messageTexts(prompts[0]!).join("\n");
        // The thread context shows the request and the answer once each.
        expect(text.split(REQUEST).length - 1).toBe(1);
        expect(text.split("Default GitHub repo set to").length - 1).toBe(1);
        expect(fixture.slackPosts(THREAD_TS)).toEqual([ANSWER, "Done."]);
      });

      it("changes nothing for a redelivered request, so a newer default stays", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("Done.");
        const first = await fixture.mention({ text: REQUEST, ts: THREAD_TS });
        await fixture.drain();
        const reactions = fixture.slackReactions(THREAD_TS).length;
        await fixture.mention({
          text: "set the default repo to getsentry/sentry",
          ts: "1712345.000300",
        });
        await fixture.drain();

        // Slack sends the first request again after the newer one.
        await fixture.retry(first.event, first.eventId);
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([ANSWER]);
        expect(fixture.slackReactions(THREAD_TS)).toHaveLength(reactions);
        expect(fixture.slackReactionsShown(THREAD_TS)).toEqual([]);
        await fixture.mention({ text: "Which repo?", ts: "1712345.000500" });
        await fixture.drain();
        const [prompt] = fixture.model.agentPrompts();
        expect(messageTexts(prompt!).join("\n")).toContain(
          "github.repo: getsentry/sentry",
        );
      });
      it("saves a request in a DM as addressed to Junior", async () => {
        const fixture = await createEngineFixture({ engine });

        await fixture.directMessage({ text: REQUEST, ts: THREAD_TS });
        await fixture.drain();

        const events = await fixture.events(
          fixture.conversationId(THREAD_TS, "dm"),
        );
        // A DM always addresses Junior, so its Message can clear needs_input.
        expect(
          events
            .filter(
              ({ type, payload }) =>
                type === "message" && payload["role"] === "user",
            )
            .map(({ payload }) => payload["meta"]),
        ).toEqual([expect.objectContaining({ explicitMention: true })]);
      });

      it("titles the thread when Slack sends the request again after a failure", async () => {
        const fixture = await createEngineFixture({ engine });
        vi.spyOn(fixture.state, "subscribe").mockRejectedValueOnce(
          new Error("state unavailable"),
        );

        // Joining the thread fails after the answer. Core's webhook fails so
        // Slack sends the request again; main's logs the failure.
        await fixture.mention({ text: REQUEST, ts: THREAD_TS }).catch(() => {});
        await fixture.drain();
        await fixture.mention({ text: REQUEST, ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([ANSWER]);
        await expect(
          fixture.conversationMetadata(fixture.conversationId(THREAD_TS)),
        ).resolves.toMatchObject({ title: expect.any(String) });
      });
    });
  },
);
