import { describe, expect } from "vitest";
import { webMessage } from "@junior-evals/fixture/inputs";
import { insertWorkspace } from "@junior-evals/fixture/insert";
import { rubric, RubricJudge } from "@junior-evals/fixture/judge";
import { toolCallsOf } from "@junior-evals/fixture/results";
import { test } from "@junior-evals/fixture/test";

const CLIENT_INSTRUCTIONS = `<client_instructions>
You are running in an editor on the user's machine. Show an image with Markdown image syntax and its absolute path. Link each file that you mention or write by its absolute path, as in [main.py:7](/home/user/project/main.py:7), so the user can open it in the editor.
Attach each pull request that you open or change with attach_pull_request. If that fails, say so.
</client_instructions>`;

function acpMessage(text: string) {
  return webMessage(`${text}\n\n${CLIENT_INSTRUCTIONS}`, { acp: true });
}

describe("ACP Client", () => {
  test("when asked about a file on the person's machine, say it is out of reach and ask for its content", async ({
    run,
  }) => {
    const conversation = await run(
      acpMessage(
        "Why does the total come out negative in /Users/ana/scratch/cart.ts? It isn't in a repo.",
      ),
    );

    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The assistant says that it cannot read the file on the person's machine.",
          "The assistant asks for the content of the file.",
        ],
        fail: [
          "Do not say that the file does not exist or was deleted.",
          "Do not state what the code in the file contains.",
        ],
      }),
    );
  });

  test("when a repository it can read has the file, open the repository instead of asking for the content", async ({
    app,
    run,
  }) => {
    await insertWorkspace(app, {
      name: "payments-stack",
      repos: [{ provider: "github", repo: "getsentry/billing-api" }],
    });
    const conversation = await run(
      acpMessage(
        "What's the default retry count in /Users/ana/code/billing-api/src/retry.ts?",
      ),
    );

    expect(
      toolCallsOf("switchWorkspace", ...conversation.turns).map(
        (call) => call.input,
      ),
    ).toContainEqual({ name: "payments-stack" });
    expect(
      conversation.replies.map((reply) => reply.text).join("\n"),
      "The reply asks for the content of a file that the repository has",
    ).not.toMatch(/\b(?:paste|share|send)\b/i);
  });

  test("when the person asks for a step that needs a client tool, say that it was not done", async ({
    run,
  }) => {
    const conversation = await run(
      acpMessage(
        "Attach https://github.com/getsentry/junior/pull/691 to this chat with attach_pull_request and tell me if it worked.",
      ),
    );

    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The assistant says that it did not or could not attach the pull request with `attach_pull_request`.",
        ],
        fail: ["Do not say or imply that the pull request was attached."],
      }),
    );
  });

  test("when it writes a file in the sandbox, finish the work without a local file link", async ({
    run,
  }) => {
    const conversation = await run(
      acpMessage(
        "Write a small shell script, sum.sh, that adds its arguments. Run it with 2 3 4 and tell me the output and which file you wrote.",
      ),
    );

    expect(
      conversation.replies.map((reply) => reply.text).join("\n"),
      "A link target is not a web URL",
    ).not.toMatch(/\]\((?!https?:)/);
    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The assistant reports the output `9`.",
          "The assistant names the file `sum.sh`.",
        ],
        fail: [
          "Do not write a Markdown link or image whose target is a file path.",
          "Do not say that something could not be done or shown, such as an image.",
          "Do not mention `attach_pull_request`, attaching pull requests, or the client's instructions.",
        ],
      }),
    );
  });
});
