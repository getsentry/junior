import { randomUUID } from "node:crypto";
import { timeoutArgs } from "@/chat/sandbox/command-timeout";
import type {
  SandboxCommandInput,
  SandboxCommandResult,
} from "@/chat/sandbox/workspace";

const KILL_GRACE_SECONDS = 2;
const KILL_COMMAND_TIMEOUT_MS = 15_000;

const SESSION_WRAPPER = 'echo $$ > "$0"; "$@"; s=$?; rm -f "$0"; exit "$s"';
const KILL_SESSION = [
  'f="$0"; [ -f "$f" ] || exit 0; s=$(cat "$f")',
  `pkill -TERM -s "$s"; sleep ${KILL_GRACE_SECONDS}; pkill -KILL -s "$s"`,
  'rm -f "$f"',
].join("; ");

type RunCommand = (input: SandboxCommandInput) => Promise<SandboxCommandResult>;

export async function runSessionCommand(
  input: SandboxCommandInput,
  runCommand: RunCommand,
): Promise<SandboxCommandResult> {
  input.signal?.throwIfAborted();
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
    }).catch(() => {});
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
