import { describe, expect, it } from "vitest";
import { isReadOnlyBashCall } from "@/chat/guardian/read-only-command";

const readOnly = (command: string, cwd?: string) =>
  isReadOnlyBashCall(cwd === undefined ? { command } : { command, cwd });

describe("isReadOnlyBashCall", () => {
  it.each([
    "ls -la",
    "pwd",
    "cat package.json",
    "cd packages/junior && ls src",
    "sed -n '1,200p' src/chat/guardian/gate.ts",
    "sed -n '/## Rules/,/^## /p' README.md",
    "sed -n '$p' notes.md",
    "rg -n 'mayReviewCall' packages/junior/src | head -20",
    "grep -rn approvalMode src --include=*.ts 2>/dev/null | wc -l",
    "find . -name '*.test.ts' -not -path './node_modules/*' | sort | uniq -c",
    "ls src/*.ts 2>&1",
    "jq '.scripts' package.json",
    "head -n 5 a.txt; tail -n 5 b.txt",
    "diff -u a.txt b.txt || true",
    "wc -l < data.csv",
  ])("skips review of `%s`", (command) => {
    expect(readOnly(command)).toBe(true);
  });

  it.each([
    // Writes, deletes, and network.
    "rm -rf build",
    "echo hi > notes.md",
    "cat a >> b",
    "curl https://example.com",
    "git status",
    "sed -i 's/a/b/' file",
    "sed -n 1p -i file",
    "sed -n '1p;w out' file",
    "find . -name '*.tmp' -delete",
    "find . -exec rm {} ;",
    "rg --pre ./decode foo",
    "sort -o out.txt in.txt",
    "uniq in.txt out.txt",
    // Another program, chained or prefixed.
    "ls && rm -rf build",
    "ls | xargs rm",
    "X=1 ls",
    "./ls",
    "sudo cat file",
    // Expansions and syntax that run more than the words show.
    "cat $FILE",
    'cat "$HOME/notes"',
    "echo $(id)",
    "echo `id`",
    "cat <(curl https://example.com)",
    "cat <<EOF",
    "echo $'\\x72m'",
    "ls &",
    "(ls)",
    "ls\nrm -rf build",
    "ls # comment",
    // Credentials.
    "env",
    "printenv",
    "cat .env",
    "cat ~/.ssh/id_rsa",
    "cat /run/secrets/deploy",
    "cat /proc/self/environ",
    "rg -n GITHUB_TOKEN .",
    "jq -n env",
  ])("reviews `%s`", (command) => {
    expect(readOnly(command)).toBe(false);
  });

  it("reviews a read in a credential directory", () => {
    expect(readOnly("ls", "/home/user/.aws")).toBe(false);
  });

  it("reviews a call without a command string", () => {
    expect(isReadOnlyBashCall({})).toBe(false);
  });
});
