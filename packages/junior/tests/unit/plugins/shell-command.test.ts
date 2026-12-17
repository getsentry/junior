import { describe, expect, it } from "vitest";
import {
  parseShellCommands,
  parseShellScript,
} from "@sentry/junior-plugin-api";

describe("parseShellCommands", () => {
  it.each([
    [
      "cd /tmp && GIT_TERMINAL_PROMPT=0 git clone x; ls | wc -l",
      [["cd", "/tmp"], ["git", "clone", "x"], ["ls"], ["wc", "-l"]],
    ],
    [
      `git commit -m 'a; git clone x' -m "say \\"hi\\" \${HOME}"`,
      [["git", "commit", "-m", "a; git clone x", "-m", 'say "hi" ${HOME}']],
    ],
    [
      "echo one\\\n two\ngh pr view",
      [
        ["echo", "one", "two"],
        ["gh", "pr", "view"],
      ],
    ],
    ["ls # git clone x\npwd", [["ls"], ["pwd"]]],
    [
      "make 2>&1 > out.log < in.txt && cat <<< 'git clone x'",
      [["make"], ["cat"]],
    ],
    [
      "cat > README.md <<'EOF'\ngit clone x\nEOF\ngit status",
      [["cat"], ["git", "status"]],
    ],
    ["cat <<-END\n\tgit clone x\n\tEND\npwd", [["cat"], ["pwd"]]],
    [
      "echo $(git rev-parse HEAD) `date`",
      [["echo"], ["git", "rev-parse", "HEAD"], ["date"]],
    ],
  ])("splits %j", (text, expected) => {
    expect(parseShellCommands(text)).toEqual(expected);
  });
});

describe("parseShellScript", () => {
  it.each([
    [
      "while true; do gh run view 1; sleep 30; done",
      {
        commands: [["true"], ["gh", "run", "view", "1"], ["sleep", "30"]],
        loop: true,
      },
    ],
    [
      "for i in 1 2; do curl -s https://x.test; done",
      { commands: [["curl", "-s", "https://x.test"]], loop: true },
    ],
    [
      "if gh pr checks 1; then echo ok; fi",
      {
        commands: [
          ["gh", "pr", "checks", "1"],
          ["echo", "ok"],
        ],
        loop: false,
      },
    ],
    [
      "timeout -s KILL 600 gh run watch 1 && nohup env A=1 sleep 5",
      {
        commands: [
          ["gh", "run", "watch", "1"],
          ["sleep", "5"],
        ],
        loop: false,
      },
    ],
    [
      "bash -lc 'until gh run view 1; do sleep 10; done'",
      {
        commands: [
          ["gh", "run", "view", "1"],
          ["sleep", "10"],
        ],
        loop: true,
      },
    ],
    [
      "echo 'while true; do sleep 60; done'",
      { commands: [["echo", "while true; do sleep 60; done"]], loop: false },
    ],
  ])("reads %j", (text, expected) => {
    expect(parseShellScript(text)).toEqual(expected);
  });
});
