import { randomUUID } from "node:crypto";
import { timeoutArgs } from "@/chat/sandbox/command-timeout";
import type {
  SandboxCommandInput,
  SandboxCommandResult,
} from "@/chat/sandbox/workspace";

// Module overview: run Vercel Sandbox commands so that a stop ends every
// process that they start. Vercel kills only a command's own process, and all
// commands share one process group, so children such as `tsc` under `pnpm`
// outlive a kill. Each command runs in its own session, under `timeout` when
// it has a time limit, and abort kills the session with a second command.

const KILL_GRACE_SECONDS = 2;
const KILL_COMMAND_TIMEOUT_MS = 15_000;

// `$0` is the session file. The shell stays the session leader, so its pid is
// the session id, and it removes the file when the command ends.
const SESSION_WRAPPER = 'echo $$ > "$0"; "$@"; s=$?; rm -f "$0"; exit "$s"';
const KILL_SESSION = [
  'f="$0"; [ -f "$f" ] || exit 0; s=$(cat "$f")',
  `pkill -TERM -s "$s"; sleep ${KILL_GRACE_SECONDS}; pkill -KILL -s "$s"`,
  'rm -f "$f"',
].join("; ");

type RunCommand = (input: SandboxCommandInput) => Promise<SandboxCommandResult>;

/**
 * Run one command in its own process session. A timeout or an abort ends
 * every process that the command started.
 */
export async function runSessionCommand(
  input: SandboxCommandInput,
  runCommand: RunCommand,
): Promise<SandboxCommandResult> {
  input.signal?.throwIfAborted();
  // With no signal and no time limit, nothing stops the command.
  if (!input.signal && !input.timeoutMs) return await runCommand(input);
  const sessionFile = `/tmp/junior-command-${randomUUID()}.sid`;
  const { timeoutMs, ...command } = input;
  const onAbort = () => {
    void runCommand({
      cmd: "sh",
      args: ["-c", KILL_SESSION, sessionFile],
      signal: AbortSignal.timeout(KILL_COMMAND_TIMEOUT_MS),
      sudo: true,
      timeoutMs: KILL_COMMAND_TIMEOUT_MS,
    }).catch(() => {
      // The sandbox may already be gone.
    });
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await runCommand({
      ...command,
      cmd: "setsid",
      args: [
        "-w",
        "sh",
        "-c",
        SESSION_WRAPPER,
        sessionFile,
        ...timeoutArgs(timeoutMs),
        input.cmd,
        ...(input.args ?? []),
      ],
    });
  } finally {
    input.signal?.removeEventListener("abort", onAbort);
  }
}
