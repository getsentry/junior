import {
  parseShellCommands,
  type PluginLogger,
  type PluginWorkspaceToolContext,
} from "@sentry/junior-plugin-api";

export const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--config-env"]);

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
  const repo = clones.find((clone) => clone !== "");
  const next = repo
    ? await nextCall(repo, ctx)
    : `Call github_cloneRepository with {"repo":"owner/name"}.`;
  return `Do not clone GitHub repositories in bash. ${next}`;
}

async function nextCall(
  repo: string,
  ctx: { log: PluginLogger; workspaces: PluginWorkspaceToolContext },
): Promise<string> {
  const cloneCall = `Call github_cloneRepository with ${JSON.stringify({ repo })}.`;
  let workspaces: string[];
  let active: { name?: string } | undefined;
  try {
    [workspaces, active] = await Promise.all([
      ctx.workspaces.findByRepository({ provider: "github", repo }),
      ctx.workspaces.active(),
    ]);
  } catch (error) {
    ctx.log.error("github.clone.workspaces_lookup.failed", {
      repo,
      error: error instanceof Error ? error.message : String(error),
    });
    return cloneCall;
  }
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
  for (const arg of args.slice(index + 1)) {
    const repo = gitHubRemoteRepo(arg);
    if (repo !== undefined) {
      return repo;
    }
  }
  return undefined;
}

function ownerSlashName(value: string): string | undefined {
  const match = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(
    value,
  );
  return match ? `${match[1]}/${match[2]}` : undefined;
}

function gitHubRemoteRepo(arg: string): string | undefined {
  if (!isGitHubRemote(arg)) {
    return undefined;
  }
  const scpPath = /^[^@/:]+@[^/:]+:(.*)$/.exec(arg)?.[1];
  const path = scpPath ?? new URL(arg).pathname.replace(/^\/+/, "");
  return ownerSlashName(path) ?? "";
}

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
