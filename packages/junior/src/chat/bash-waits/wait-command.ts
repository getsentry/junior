import { parseShellScript } from "@sentry/junior-plugin-api";

const LONG_SLEEP_SECONDS = 30;
const DURATION_RE = /^(\d+(?:\.\d+)?|\.\d+)([smhd]?)$/;
const UNIT_SECONDS: Record<string, number> = {
  "": 1,
  s: 1,
  m: 60,
  h: 3600,
  d: 86_400,
};
const REQUEST_PROGRAMS = new Set(["curl", "wget"]);
const LOCAL_HOSTS = new Set(["0.0.0.0", "[::1]", "localhost"]);

type BashWaitReason = "bash_poll_loop" | "bash_sleep";

export function bashWaitReason(command: string): BashWaitReason | undefined {
  const script = parseShellScript(command);
  const sleeps = script.commands.filter(([program]) => program === "sleep");
  if (sleeps.length === 0) return undefined;
  if (script.loop && script.commands.some(requestsRemoteHost)) {
    return "bash_poll_loop";
  }
  return sleeps.some((words) => sleepSeconds(words) >= LONG_SLEEP_SECONDS)
    ? "bash_sleep"
    : undefined;
}

function sleepSeconds([, ...args]: string[]): number {
  let seconds = 0;
  for (const arg of args) {
    if (arg === "infinity") return Number.POSITIVE_INFINITY;
    const match = DURATION_RE.exec(arg);
    if (!match) return 0;
    seconds += Number(match[1]) * UNIT_SECONDS[match[2]!]!;
  }
  return seconds;
}

function requestsRemoteHost([program, ...args]: string[]): boolean {
  if (program === undefined || !REQUEST_PROGRAMS.has(program)) return false;
  return args.some((arg) => {
    if (!arg.includes("://")) return false;
    let hostname: string;
    try {
      hostname = new URL(arg).hostname;
    } catch {
      return false;
    }
    return (
      hostname !== "" &&
      !LOCAL_HOSTS.has(hostname) &&
      !hostname.endsWith(".localhost") &&
      !hostname.startsWith("127.")
    );
  });
}
