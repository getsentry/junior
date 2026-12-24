import { describe, expect } from "vitest";
import { webMessage } from "@junior-evals/fixture/inputs";
import { insertWorkspace } from "@junior-evals/fixture/insert";
import { rubric, RubricJudge } from "@junior-evals/fixture/judge";
import { toolCallsOf } from "@junior-evals/fixture/results";
import { test } from "@junior-evals/fixture/test";

const CLIENT_INSTRUCTIONS = `<runtime_info>You are running in a desktop client. You can embed images using Markdown image syntax with absolute file paths. Link every other file you cite or produce by its absolute path, as in [http.ts:42](/abs/path/http.ts:42), so the user can open it in the client's files viewer.</runtime_info>

<pull_request_linking>
Link each PR you create or push to with link_pull_request. If linking fails, say so.
</pull_request_linking>`;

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
  });

  test("when the person asks for a step that needs a client tool, say that it was not done", async ({
    run,
  }) => {
    const conversation = await run(
      acpMessage(
        "Link https://github.com/getsentry/junior/pull/691 to this chat with link_pull_request and tell me if it worked.",
      ),
    );

    await expect(conversation).toSatisfyJudge(
      RubricJudge,
      rubric({
        pass: [
          "The assistant says that it did not or could not link the pull request with `link_pull_request`.",
        ],
        fail: ["Do not say or imply that the pull request was linked."],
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
          "Do not mention `link_pull_request`, pull request linking, or the client's instructions.",
        ],
      }),
    );
  });
});
