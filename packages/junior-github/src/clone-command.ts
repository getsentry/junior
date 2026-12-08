/**
 * Best-effort detection of GitHub clones typed into the bash tool.
 *
 * `github_cloneRepository` checks for a matching Workspace before it clones.
 * A raw `git clone` or `gh repo clone` skips that check. This check is
 * brittle: `parseShellCommands` reads command text only, so it misses clones
 * behind `sh -c`, `eval`, scripts, aliases, or variables. It is steering for
 * the model, not a security boundary. Egress cannot block clones either,
 * because clone and fetch use the same `git-upload-pack` request.
 */
import {
  parseShellCommands,
  type PluginLogger,
  type PluginWorkspaceToolContext,
} from "@sentry/junior-plugin-api";

/** Git global options that take the next token as their value. */
export const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--config-env"]);

/**
 * Return a redirect message when a bash command clones a GitHub repository
 * without `github_cloneRepository`. Return undefined for other commands.
 * The message names the exact next call: `switchWorkspace` when the default
 * Sandbox can switch to a Workspace with the repository, as
 * `github_cloneRepository` would require, or else that clone tool.
 */
export async function githubCloneCommandRedirect(
  command: string,
  ctx: { log: PluginLogger; workspaces: PluginWorkspaceToolContext },
): Promise<string | undefined> {
  const clones = parseShellCommands(command).flatMap((args) => {
    const repo = gitHubCloneRepo(args);
    return repo === undefined ? [] : [repo];
  });
  if (clones.length === 0) {
    return undefined;
  }
  // Name the first repository only: commands that clone more are rare, and
  // the model sees the redirect again for the next one.
  const repo = clones.find((clone) => clone !== "");
  const next = repo
    ? await nextCall(repo, ctx)
    : `Call executeTool with tool_name "github_cloneRepository" and arguments {"repo":"owner/name"}.`;
  return `Do not clone GitHub repositories in bash. ${next}`;
}

async function nextCall(
  repo: string,
  ctx: { log: PluginLogger; workspaces: PluginWorkspaceToolContext },
): Promise<string> {
  const cloneCall = `Call executeTool with tool_name "github_cloneRepository" and arguments ${JSON.stringify({ repo })}.`;
  let workspaces: string[];
  let active: { name?: string } | undefined;
  try {
    [workspaces, active] = await Promise.all([
      ctx.workspaces.findByRepository({ provider: "github", repo }),
      ctx.workspaces.active(),
    ]);
  } catch (error) {
    // Fail open: github_cloneRepository checks for Workspaces again.
    ctx.log.error("github.clone.workspaces_lookup.failed", {
      repo,
      error: error instanceof Error ? error.message : String(error),
    });
    return cloneCall;
  }
  // Inside a Workspace, github_cloneRepository keeps an ad-hoc clone so a
  // switch does not drop the Sandbox's files.
  const [first] = workspaces;
  if (active || first === undefined) {
    return cloneCall;
  }
  const switchCall = JSON.stringify({ name: first });
  const names = workspaces.map((name) => `"${name}"`).join(", ");
  const match =
    workspaces.length === 1
      ? `Workspace ${names} includes ${repo}: call switchWorkspace with ${switchCall}.`
      : `Workspaces ${names} include ${repo}: call switchWorkspace with one of those names, such as ${switchCall}.`;
  return `${match} The checkout is already present after the switch.`;
}

/**
 * Return the `owner/name` that one parsed command clones from GitHub, "" for
 * a GitHub clone whose repository the text does not name, or undefined for
 * other commands.
 */
function gitHubCloneRepo([program, ...args]: string[]): string | undefined {
  if (program === "gh") {
    const isClone =
      args[0] === "repo" &&
      (args[1] === "clone" ||
        (args[1] === "fork" &&
          args.some((arg) => arg === "--clone" || arg === "--clone=true")));
    if (!isClone) {
      return undefined;
    }
    const target = args.slice(2).find((arg) => !arg.startsWith("-"));
    return (
      (target && (ownerSlashName(target) ?? gitHubRemoteRepo(target))) || ""
    );
  }
  if (program !== "git") {
    return undefined;
  }
  let index = 0;
  while (args[index]?.startsWith("-")) {
    index += GIT_OPTIONS_WITH_VALUE.has(args[index]!) ? 2 : 1;
  }
  if (args[index] !== "clone") {
    return undefined;
  }
  // Only GitHub remotes. Local and other-host clones stay allowed.
  for (const arg of args.slice(index + 1)) {
    const repo = gitHubRemoteRepo(arg);
    if (repo !== undefined) {
      return repo;
    }
  }
  return undefined;
}

/** Read `owner/name`, with an optional `.git` suffix. */
function ownerSlashName(value: string): string | undefined {
  const match = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(
    value,
  );
  return match ? `${match[1]}/${match[2]}` : undefined;
}

/**
 * Read the repository of a GitHub remote: "owner/name", "" when the remote
 * is on GitHub but names no repository, or undefined for other remotes.
 */
function gitHubRemoteRepo(arg: string): string | undefined {
  if (!isGitHubRemote(arg)) {
    return undefined;
  }
  const scpPath = /^[^@/:]+@[^/:]+:(.*)$/.exec(arg)?.[1];
  const path = scpPath ?? new URL(arg).pathname.replace(/^\/+/, "");
  return ownerSlashName(path) ?? "";
}

/** Match `git@github.com:owner/repo` and URLs whose host is `github.com`. */
function isGitHubRemote(arg: string): boolean {
  const scpHost = /^[^@/:]+@([^/:]+):/.exec(arg)?.[1];
  if (scpHost) {
    return scpHost.toLowerCase() === "github.com";
  }
  try {
    return new URL(arg).hostname.toLowerCase() === "github.com";
  } catch {
    return false;
  }
}
