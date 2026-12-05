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
  "fetch",
  "log",
  "ls-remote",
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
 * heredoc, a glob, a comment, a subshell, a background job, or a newline.
 */
function simpleCommands(command: string): string[][] | undefined {
  if (/[`\n]|\$\(|<</.test(command)) return undefined;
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
      if (typeof tokens[index + 1] !== "string") return undefined;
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

// A branch delete is a delete, not a push, so the model judges it.
function deletes(arg: string): boolean {
  return arg === "--delete" || arg === "-d" || /^\+?:/.test(arg);
}

// A push to a URL or `--repo` that is not GitHub names its own destination, so
// the model judges it. A named remote or a local path stays decided here.
function namesOtherHost(arg: string): boolean {
  if (arg.startsWith("--repo")) return true;
  if (arg.includes("://")) {
    return !URL.canParse(arg) || new URL(arg).hostname !== "github.com";
  }
  const scpHost = /^[^/:@]+@([^/:]+):/.exec(arg)?.[1];
  return scpHost !== undefined && scpHost.toLowerCase() !== "github.com";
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
      if (args.some((arg) => deletes(arg) || namesOtherHost(arg))) {
        return undefined;
      }
      pushes = true;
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
