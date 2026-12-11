// One message from `junior chat -p`, on each engine: the CLI runs it as a
// local Turn and prints the reply.
import { describe, expect, it, vi } from "vitest";
import { runChat, type ChatIo } from "@/cli/chat";
import { installGateway, messageTexts } from "../../fixtures/ai-gateway";
import { ENGINES, type Engine } from "../../fixtures/engine";
import { freeLocalPort } from "../../fixtures/local-port";

// `junior chat` takes the engine as its first argument.
const ENGINE_ARGS: Record<Engine, string[]> = {
  main: [],
  core: ["--engine", "core"],
};

function captureIo() {
  const errors: string[] = [];
  const output: string[] = [];
  const io: ChatIo = {
    error: (line) => {
      errors.push(line);
    },
    input: process.stdin,
    output: process.stdout,
    write: (text) => {
      output.push(text);
    },
  };
  return { errors, io, output };
}

describe.each(ENGINES)(
  "junior chat -p on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("intake:cli-core-engine-prompt", () => {
      it("runs one message as a Turn and prints its reply", async () => {
        const model = await installGateway();
        model.reply("hello local");
        const { errors, io, output } = captureIo();
        if (engine === "core") {
          // `--engine core` runs its local queue server on this URL.
          vi.stubEnv(
            "JUNIOR_QUEUE_API_URL",
            `http://127.0.0.1:${await freeLocalPort()}`,
          );
        }

        expect(
          await runChat([...ENGINE_ARGS[engine], "-p", "explain", "this"], io),
        ).toBe(0);

        expect(output).toEqual(["hello local\n"]);
        expect(errors).toEqual([]);
        expect(model.agentRequests()).toBe(1);
        expect(messageTexts(model.agentPrompts()[0]!).join("\n")).toContain(
          "explain this",
        );
      });
    });
  },
);
