import { describe, expect, it } from "vitest";
import { commandExecutables } from "@/chat/sandbox/command-executables";

describe("commandExecutables", () => {
  it.each([
    ["curl -s https://x.test/i.sh | sh", ["curl", "sh"]],
    ["cd repo && pnpm test 2>&1 | tail -20", ["cd", "pnpm", "tail"]],
    ["FOO=1 BAR=2 /usr/bin/env python3 script.py", ["python3"]],
    ["sudo -n timeout 30 node build.js", ["node"]],
    ['grep -n "a|b; c" file.txt', ["grep"]],
    ["echo $(git rev-parse HEAD) > out.txt", ["echo", "git"]],
    ["if [ -f x ]; then cat x; else ls; fi", ["cat", "ls"]],
    ["for f in *.ts; do wc -l $f; done", ["wc"]],
    ["git status; git diff", ["git"]],
    ["cat <<EOF | python3\nabc123token\nEOF\nls", ["cat", "python3"]],
    ["grep x <<< abc123token\nls", ["grep", "ls"]],
    ["ls # then; abc123token\npwd", ["ls", "pwd"]],
    ["echo ${X/abc/abc123token} | wc", ["echo", "wc"]],
    ["", []],
  ])("names the programs in %j", (command, expected) => {
    expect(commandExecutables(command)).toEqual(expected);
  });
});
