// Reference documents that the app ships in its home: the bootstrap context
// names each one with its Sandbox path, and `readFile` reads it there.
import { describe, expect, it } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import { toolResults } from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const RUNBOOK = "# Deploy runbook\n\nRoll back with `deploy revert`.\n";

describe.each(ENGINES)(
  "reference files on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("model-prompt:reference-files-block", () => {
      it("lists each reference file with its Sandbox path, and readFile reads it", async () => {
        const fixture = await createEngineFixture({
          engine,
          referenceFiles: { "runbook.md": RUNBOOK },
        });
        fixture.model.reply(
          {
            text: "",
            toolCalls: [
              {
                name: "readFile",
                arguments: { path: "/vercel/sandbox/data/runbook.md" },
              },
            ],
          },
          "Roll back with deploy revert.",
        );

        await fixture.mention({ text: "how do I roll back?", ts: THREAD_TS });
        await fixture.drain();

        const [first, second] = fixture.model.agentPrompts();
        expect(messageTexts(first!).join("\n")).toContain(
          [
            "<reference-files>",
            "Additional reference documents available in the sandbox. Read them with `readFile` when relevant.",
            "- runbook.md (/vercel/sandbox/data/runbook.md)",
            "</reference-files>",
          ].join("\n"),
        );
        expect(toolResults(second).join("\n")).toContain(
          "Roll back with `deploy revert`.",
        );
      });
    });
  },
);
