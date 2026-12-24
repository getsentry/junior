import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { timeoutArgs } from "@/chat/sandbox/command-timeout";
import { dockerJson, dockerOkStream } from "@/chat/sandbox/docker/api";
import { sleep } from "@/chat/sleep";
import type {
  SandboxCommandInput,
  SandboxCommandResult,
} from "@/chat/sandbox/workspace";
import type { BaseContext } from "@/base-context";

export const COMMAND_STATE_DIR = "/var/tmp/junior-commands";
export const SANDBOX_USER = "ubuntu";
const KILL_GRACE_MS = 2_000;
const EXIT_POLL_MS = 250;

interface ExecInspect {
  ExitCode: number | null;
  Running: boolean;
}

function envList(env: Record<string, string> | undefined): string[] {
  return Object.entries(env ?? {}).map(([key, value]) => `${key}=${value}`);
}

async function createExec(
  app: Pick<BaseContext, "config">,
  containerId: string,
  input: {
    cmd: string[];
    cwd?: string | undefined;
    env?: Record<string, string> | undefined;
    root?: boolean | undefined;
    attach: boolean;
  },
  signal?: AbortSignal,
): Promise<string> {
  const created = await dockerJson<{ Id: string }>(app, {
    method: "POST",
    path: `/containers/${encodeURIComponent(containerId)}/exec`,
    body: {
      AttachStdout: input.attach,
      AttachStderr: input.attach,
      Cmd: input.cmd,
      Env: envList(input.env),
      User: input.root ? "root" : SANDBOX_USER,
      ...(input.cwd ? { WorkingDir: input.cwd } : undefined),
    },
    signal,
  });
  return created.Id;
}

async function demux(
  stream: Readable,
): Promise<{ stdout: string; stderr: string }> {
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let pending = Buffer.alloc(0);
  for await (const chunk of stream) {
    pending = Buffer.concat([
      pending,
      Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
    ]);
    while (pending.length >= 8) {
      const size = pending.readUInt32BE(4);
      if (pending.length < 8 + size) break;
      const frame = pending.subarray(8, 8 + size);
      if (pending[0] === 2) stderr.push(frame);
      else stdout.push(frame);
      pending = pending.subarray(8 + size);
    }
  }
  return {
    stdout: Buffer.concat(stdout).toString("utf8"),
    stderr: Buffer.concat(stderr).toString("utf8"),
  };
}

async function waitForExit(
  app: Pick<BaseContext, "config">,
  execId: string,
): Promise<number> {
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- Poll until the command ends.
    const inspect = await dockerJson<ExecInspect>(app, {
      path: `/exec/${execId}/json`,
    });
    if (!inspect.Running) return inspect.ExitCode ?? -1;
    // oxlint-disable-next-line no-await-in-loop -- Wait before the next exit check.
    await sleep(EXIT_POLL_MS);
  }
}

async function killGroup(
  app: Pick<BaseContext, "config">,
  containerId: string,
  id: string,
  signalName: "TERM" | "KILL",
) {
  const pidFile = `${COMMAND_STATE_DIR}/${id}.pid`;
  await runRawExec(app, containerId, {
    cmd: [
      "sh",
      "-c",
      `[ -f ${pidFile} ] && kill -${signalName} -- -"$(cat ${pidFile})" 2>/dev/null; true`,
    ],
    root: true,
  });
}

export async function runRawExec(
  app: Pick<BaseContext, "config">,
  containerId: string,
  input: {
    cmd: string[];
    cwd?: string;
    env?: Record<string, string>;
    root?: boolean;
  },
  signal?: AbortSignal,
): Promise<SandboxCommandResult> {
  const execId = await createExec(
    app,
    containerId,
    { ...input, attach: true },
    signal,
  );
  const stream = await dockerOkStream(app, {
    method: "POST",
    path: `/exec/${execId}/start`,
    body: { Detach: false, Tty: false },
    signal,
  });
  const output = await demux(stream);
  return { exitCode: await waitForExit(app, execId), ...output };
}

export async function runSandboxCommand(
  app: Pick<BaseContext, "config">,
  containerId: string,
  input: SandboxCommandInput,
): Promise<SandboxCommandResult> {
  input.signal?.throwIfAborted();
  const id = randomUUID();
  const pidFile = `${COMMAND_STATE_DIR}/${id}.pid`;
  const execId = await createExec(app, containerId, {
    cmd: [
      "setsid",
      "-w",
      "sh",
      "-c",
      `echo $$ > ${pidFile}; exec "$@"`,
      "sh",
      ...timeoutArgs(input.timeoutMs),
      input.cmd,
      ...(input.args ?? []),
    ],
    cwd: input.cwd,
    env: input.env,
    root: input.sudo,
    attach: true,
  });
  const stream = await dockerOkStream(app, {
    method: "POST",
    path: `/exec/${execId}/start`,
    body: { Detach: false, Tty: false },
  });
  const signal = input.signal;
  const onAbort = () => {
    void (async () => {
      await killGroup(app, containerId, id, "TERM");
      await sleep(KILL_GRACE_MS);
      await killGroup(app, containerId, id, "KILL");
    })().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const output = await demux(stream);
    signal?.throwIfAborted();
    return { exitCode: await waitForExit(app, execId), ...output };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    void runRawExec(app, containerId, {
      cmd: ["rm", "-f", pidFile],
      root: true,
    }).catch(() => {});
  }
}

export async function startDetachedCommand(
  app: Pick<BaseContext, "config">,
  containerId: string,
  input: SandboxCommandInput,
): Promise<string> {
  const id = randomUUID();
  const dir = `${COMMAND_STATE_DIR}/${id}`;
  const execId = await createExec(
    app,
    containerId,
    {
      cmd: [
        "sh",
        "-c",
        [
          `mkdir -p ${dir}`,
          `"$@" >${dir}/stdout 2>${dir}/stderr`,
          `echo $? >${dir}/exit.tmp`,
          `mv ${dir}/exit.tmp ${dir}/exit`,
        ].join("; "),
        "sh",
        ...timeoutArgs(input.timeoutMs),
        input.cmd,
        ...(input.args ?? []),
      ],
      cwd: input.cwd,
      env: input.env,
      root: input.sudo,
      attach: false,
    },
    input.signal,
  );
  await dockerJson(app, {
    method: "POST",
    path: `/exec/${execId}/start`,
    body: { Detach: true, Tty: false },
    signal: input.signal,
  });
  return id;
}

async function readCommandFile(
  app: Pick<BaseContext, "config">,
  containerId: string,
  id: string,
  name: "exit" | "stdout" | "stderr",
  signal?: AbortSignal,
): Promise<string | null> {
  const result = await runRawExec(
    app,
    containerId,
    { cmd: ["cat", `${COMMAND_STATE_DIR}/${id}/${name}`], root: true },
    signal,
  );
  return result.exitCode === 0 ? result.stdout : null;
}

export async function waitForDetachedCommand(
  app: Pick<BaseContext, "config">,
  containerId: string,
  id: string,
  signal: AbortSignal,
): Promise<{
  exitCode: number;
  stdout(): Promise<string>;
  stderr(): Promise<string>;
}> {
  for (;;) {
    signal.throwIfAborted();
    // oxlint-disable-next-line no-await-in-loop -- Poll until the command ends.
    const exit = await readCommandFile(app, containerId, id, "exit", signal);
    if (exit !== null) {
      return {
        exitCode: Number.parseInt(exit.trim(), 10),
        stdout: async () =>
          (await readCommandFile(app, containerId, id, "stdout")) ?? "",
        stderr: async () =>
          (await readCommandFile(app, containerId, id, "stderr")) ?? "",
      };
    }
    // oxlint-disable-next-line no-await-in-loop -- Wait before the next exit check.
    await sleep(EXIT_POLL_MS, signal);
  }
}
