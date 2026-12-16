import { parseShellScript } from "@sentry/junior-plugin-api";

type GitHubWaitReason = "gh_poll_loop" | "gh_pr_checks_watch" | "gh_run_watch";

export const GITHUB_WAIT_NUDGE =
  "This command waits on GitHub in bash, which holds the Turn open and polls GitHub. Do not watch checks or runs in bash. To act when a pull request's checks finish, call `watchEvents` on the pull request with `pull_request.checks.completed`, then end the Turn. A later Turn starts when the event arrives.";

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
