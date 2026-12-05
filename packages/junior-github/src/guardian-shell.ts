/**
 * The GitHub plugin's decision for a shell command (`plugin-decision`):
 * `allow` for a `git push`. Egress owns which refs a push may change. The
 * allow covers the whole command, so a command with anything besides pushes,
 * local git, and output filters gets no decision, and the model judges it.
 */
import type { GuardianResult } from "@sentry/junior-plugin-api";
// The `shell-quote` index types patch the global `Array#join` type; this
// subpath has the parser without that.
import parse from "shell-quote/parse.js";

// Commands around the push whose effect stays in the Sandbox or only reads.
const LOCAL_COMMANDS = new Set([
  "cat",
  "cd",
  "echo",
  "grep",
  "head",
  "tail",
  "true",
  "wc",
]);
const LOCAL_GIT = new Set([
  "add",
  "commit",
  "diff",
  "log",
  "merge",
  "rev-parse",
  "show",
  "status",
]);
const CHAIN_OPS = new Set(["&&", "||", ";", "|"]);
const REDIRECT_OPS = new Set([">", ">>", ">&"]);
type Token = parse.ParseEntry | { op: "var"; key: string };

/**
 * The simple commands of a chain, each as its words, or undefined when the
 * command has anything that code cannot read: a variable, a substitution, a
 * heredoc, a glob, a brace expansion, a comment, a subshell, a background
 * job, a newline, or a redirect to a file.
 */
function simpleCommands(command: string): string[][] | undefined {
  if (/[`\n{]|\$\(|<</.test(command)) return undefined;
  const tokens: Token[] = parse(command, (key) => ({ op: "var", key }));
  const commands: string[][] = [[]];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) break;
    if (typeof token === "string") {
      commands.at(-1)?.push(token);
    } else if ("op" in token && CHAIN_OPS.has(token.op)) {
      commands.push([]);
    } else if ("op" in token && REDIRECT_OPS.has(token.op)) {
      // A file descriptor before a redirect belongs to it, as in `2>&1`.
      const words = commands.at(-1);
      if (words && /^\d$/.test(words.at(-1) ?? "")) words.pop();
      const target = tokens[index + 1];
      const fd = token.op === ">&" && /^\d$/.test(String(target));
      if (!fd && target !== "/dev/null") return undefined;
      index += 1;
    } else {
      return undefined;
    }
  }
  return commands.filter((words) => words.length > 0);
}

/** The git subcommand and its arguments, after `timeout` and `git -C`. */
function gitArgs(words: readonly string[]): readonly string[] | undefined {
  let rest = words;
  if (rest[0] === "timeout" && /^\d+[smh]?$/.test(rest[1] ?? "")) {
    rest = rest.slice(2);
  }
  if (rest[0] !== "git") return undefined;
  rest = rest.slice(1);
  while (rest[0] === "-C" || rest[0] === "--no-pager") {
    rest = rest.slice(rest[0] === "-C" ? 2 : 1);
  }
  return rest;
}

// Push flags that only change output, tracking, or how a branch update is
// forced. Any other flag, such as `--delete`, `--mirror`, `--prune`, `--repo`,
// or `--receive-pack`, gets no decision, so the model judges it.
const PUSH_FLAGS = new Set([
  "--dry-run",
  "--force",
  "--force-if-includes",
  "--force-with-lease",
  "--no-verify",
  "--porcelain",
  "--progress",
  "--quiet",
  "--set-upstream",
  "--verbose",
]);
const SHORT_PUSH_FLAGS = /^-[fnquv]+$/;
// A remote name, or a GitHub URL. A local path or another host names its own
// destination, so the model judges it.
const REMOTE_NAME = /^[\w.-]+$/;
const GITHUB_SCP = /^git@github\.com:[\w.-]+\/[\w.-]+$/;

/** Whether `git push` arguments only update branches on a GitHub remote. */
function plainPush(args: readonly string[]): boolean {
  const positional: string[] = [];
  for (const arg of args) {
    if (!arg.startsWith("-")) {
      positional.push(arg);
    } else if (
      !SHORT_PUSH_FLAGS.test(arg) &&
      !PUSH_FLAGS.has(arg.split("=")[0] ?? "")
    ) {
      return false;
    }
  }
  const [remote, ...refspecs] = positional;
  return (
    (remote === undefined || githubRemote(remote)) &&
    // A refspec with an empty source deletes the branch.
    refspecs.every((refspec) => !/^\+?:/.test(refspec))
  );
}

function githubRemote(remote: string): boolean {
  if (REMOTE_NAME.test(remote) || GITHUB_SCP.test(remote)) return true;
  return (
    remote.startsWith("https://") &&
    URL.canParse(remote) &&
    new URL(remote).hostname === "github.com"
  );
}

/**
 * Whether `git fetch` or `git ls-remote` arguments only read from a GitHub
 * remote: no remote program, such as `--upload-pack`, and no other host.
 */
function plainFetch(args: readonly string[]): boolean {
  const remote = args.find((arg) => !arg.startsWith("-"));
  return (
    !args.some((arg) => /^--(upload-pack|exec)/.test(arg)) &&
    (remote === undefined || githubRemote(remote))
  );
}

/**
 * The `guardian.shell` hook of the GitHub plugin: `allow` for a command that
 * pushes and otherwise only runs local git and output filters.
 */
export async function githubGuardianShell(
  command: string,
): Promise<GuardianResult | undefined> {
  const commands = simpleCommands(command);
  if (!commands) return undefined;
  let pushes = false;
  for (const words of commands) {
    const args = gitArgs(words);
    if (args?.[0] === "push") {
      if (!plainPush(args.slice(1))) return undefined;
      pushes = true;
    } else if (args?.[0] === "fetch" || args?.[0] === "ls-remote") {
      if (!plainFetch(args.slice(1))) return undefined;
    } else if (
      args ? !LOCAL_GIT.has(args[0] ?? "") : !LOCAL_COMMANDS.has(words[0] ?? "")
    ) {
      return undefined;
    }
  }
  return pushes
    ? {
        target: "git push",
        audience: "world",
        decision: "allow",
        reason: "git-push",
      }
    : undefined;
}
