import { parseShellScript } from "@sentry/junior-plugin-api";

type GitHubWaitReason = "gh_poll_loop" | "gh_pr_checks_watch" | "gh_run_watch";

export const GITHUB_WAIT_REDIRECT =
  "This command waits on GitHub in bash, so it did not run: `gh run watch`, `gh pr checks --watch`, or a loop that polls `gh` blocks the Turn. To act when a pull request's checks finish, rely on the Watch that a tool result already set, or call watchEvents on the pull request with `pull_request.checks.completed`, then end the Turn. Only when no Watch or timer fits, call bash again with `allow_wait` set to true.";

export function gitHubWaitReason(
  command: string,
): GitHubWaitReason | undefined {
  const script = parseShellScript(command);
  const gh = script.commands.filter(([program]) => program === "gh");
  if (gh.some(([, group, action]) => group === "run" && action === "watch")) {
    return "gh_run_watch";
  }
  if (
    gh.some(
      ([, group, action, ...args]) =>
        group === "pr" &&
        action === "checks" &&
        args.some((arg) => arg === "--watch" || arg === "--watch=true"),
    )
  ) {
    return "gh_pr_checks_watch";
  }
  const sleeps = script.commands.some(([program]) => program === "sleep");
  return script.loop && sleeps && gh.length > 0 ? "gh_poll_loop" : undefined;
}
