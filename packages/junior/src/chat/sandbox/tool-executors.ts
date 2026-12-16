import {
  createCommandResourceProbe,
  MIN_MEASURED_COMMAND_MS,
} from "@/chat/sandbox/command-resources";
import { buildNonInteractiveShellScript } from "@/chat/sandbox/noninteractive-command";
import {
  SANDBOX_AGENT_CGROUP,
  SANDBOX_COMMAND_PATH,
  SANDBOX_WORKSPACE_ROOT,
} from "@/chat/sandbox/paths";
import { SteeringInterruptError } from "@/chat/sandbox/steering-interrupt";
import type {
  SandboxCommandResult,
  SandboxFileSystem,
  SandboxSession,
} from "@/chat/sandbox/workspace";

const MAX_CAPTURED_OUTPUT_CHARS = 1_000_000;
export const DEFAULT_BASH_COMMAND_TIMEOUT_MS = 5 * 60 * 1000;
const SANDBOX_TIMEOUT_GRACE_MS = 30 * 1000;
const SIGNAL_EXIT_CODES = new Set([137, 143]);
const JOIN_AGENT_CGROUP = `{ printf '%s\\n' "$$" | sudo -n tee ${SANDBOX_AGENT_CGROUP}/cgroup.procs >/dev/null; } 2>/dev/null || :`;

export interface SandboxToolExecutors {
  sandboxId: string;
  sessionId: string;
  keepsFilesAcrossSessions: boolean;
  bash: (input: {
    command: string;
    cwd?: string;
    env?: Record<string, string>;
    signal?: AbortSignal;
    timeoutMs?: number;
  }) => Promise<{
    stdout: string;
    stderr: string;
    exitCode: number;
    stdoutTruncated: boolean;
    stderrTruncated: boolean;
    aborted?: boolean;
    timedOut?: boolean;
    resources?: Record<string, number>;
  }>;
  fs: SandboxFileSystem;
  runCommand: SandboxSession["runCommand"];
}

function captureOutput(output: string): { value: string; truncated: boolean } {
  if (output.length <= MAX_CAPTURED_OUTPUT_CHARS) {
    return { value: output, truncated: false };
  }
  return {
    value: `${output.slice(0, MAX_CAPTURED_OUTPUT_CHARS)}\n\n[output over the ${MAX_CAPTURED_OUTPUT_CHARS} char size limit: ${output.length - MAX_CAPTURED_OUTPUT_CHARS} chars not kept]`,
    truncated: true,
  };
}

const STEERED_COMMAND_NOTICE =
  "Command stopped because a new message arrived. It may have partly run.";

function getCommandAbortedResult(reason: unknown) {
  return {
    stdout: "",
    stderr:
      reason instanceof SteeringInterruptError
        ? STEERED_COMMAND_NOTICE
        : "Command aborted because the agent turn was cancelled.",
    exitCode: 130,
    stdoutTruncated: false,
    stderrTruncated: false,
    aborted: true as const,
  };
}

async function readCommandOutput(commandResult: SandboxCommandResult): Promise<{
  stdout: string;
  stderr: string;
  exitCode: number;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}> {
  const stdout = captureOutput(commandResult.stdout);
  const stderr = captureOutput(commandResult.stderr);
  return {
    stdout: stdout.value,
    stderr: stderr.value,
    exitCode: commandResult.exitCode,
    stdoutTruncated: stdout.truncated,
    stderrTruncated: stderr.truncated,
  };
}

export function createToolExecutors(
  sandboxInstance: SandboxSession,
  options: {
    commandEnv: () => Promise<Record<string, string>>;
    throwIfSessionStopped: (session: SandboxSession) => Promise<void>;
  },
): SandboxToolExecutors {
  return {
    sandboxId: sandboxInstance.sandboxId,
    sessionId: sandboxInstance.sessionId,
    keepsFilesAcrossSessions: sandboxInstance.keepsFilesAcrossSessions,
    bash: async (input) => {
      let timedOut = false;
      let aborted = false;
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      const probe = createCommandResourceProbe();
      let startedAtMs: number | undefined;
      const measureResources = async (): Promise<{
        resources?: Record<string, number>;
      }> => {
        if (
          startedAtMs === undefined ||
          aborted ||
          input.signal?.aborted ||
          Date.now() - startedAtMs < MIN_MEASURED_COMMAND_MS
        ) {
          return {};
        }
        const resources = await probe.read(sandboxInstance);
        return Object.keys(resources).length > 0 ? { resources } : {};
      };
      try {
        if (input.signal?.aborted) {
          return getCommandAbortedResult(input.signal?.reason);
        }
        const sandboxCommandEnv = await options.commandEnv();
        if (input.signal?.aborted) {
          return getCommandAbortedResult(input.signal?.reason);
        }
        const script = `${JOIN_AGENT_CGROUP}\n${probe.startScript}\n${buildNonInteractiveShellScript(
          input.command,
          {
            env: { ...sandboxCommandEnv, ...(input.env ?? {}) },
            path: SANDBOX_COMMAND_PATH,
          },
        )}`;
        const controller = new AbortController();
        const timeoutMs =
          input.timeoutMs && input.timeoutMs > 0
            ? input.timeoutMs
            : DEFAULT_BASH_COMMAND_TIMEOUT_MS;
        onAbort = () => {
          aborted = true;
          controller.abort(input.signal?.reason);
        };
        if (input.signal) {
          input.signal.addEventListener("abort", onAbort, { once: true });
          if (input.signal.aborted) {
            onAbort();
          }
        }
        timeoutId = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs);
        timeoutId.unref?.();
        startedAtMs = Date.now();
        const commandResult = await sandboxInstance.runCommand({
          cmd: "bash",
          args: ["-c", script],
          cwd: input.cwd ?? SANDBOX_WORKSPACE_ROOT,
          signal: controller.signal,
          timeoutMs: timeoutMs + SANDBOX_TIMEOUT_GRACE_MS,
        });
        if (SIGNAL_EXIT_CODES.has(commandResult.exitCode)) {
          await options.throwIfSessionStopped(sandboxInstance);
        }
        const output = await readCommandOutput(commandResult);
        if (input.signal?.reason instanceof SteeringInterruptError) {
          return {
            ...output,
            stderr: [output.stderr, STEERED_COMMAND_NOTICE]
              .filter(Boolean)
              .join("\n"),
            aborted: true as const,
          };
        }
        return { ...output, ...(await measureResources()) };
      } catch (error) {
        if (timedOut) {
          return {
            ...(await measureResources()),
            stdout: "",
            stderr: `Command timed out after ${
              input.timeoutMs && input.timeoutMs > 0
                ? input.timeoutMs
                : DEFAULT_BASH_COMMAND_TIMEOUT_MS
            }ms`,
            exitCode: 124,
            stdoutTruncated: false,
            stderrTruncated: false,
            timedOut: true,
          };
        }
        if (aborted || input.signal?.aborted) {
          return getCommandAbortedResult(input.signal?.reason);
        }
        throw error;
      } finally {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
        if (input.signal && onAbort) {
          input.signal.removeEventListener("abort", onAbort);
        }
      }
    },
    fs: sandboxInstance.fs,
    runCommand: async (input) => await sandboxInstance.runCommand(input),
  };
}
