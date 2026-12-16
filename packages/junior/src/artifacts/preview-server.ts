import type { AppContext } from "@/app/context-types";
import { SANDBOX_SCRATCH_ROOT } from "@/chat/sandbox/paths";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { artifactPreviewSecret, PREVIEW_SECRET_HEADER } from "./preview";
import { artifactPreviewUrl, GIT_TIMEOUT_MS } from "./tool-support";

export const DEV_SERVER_PORT = 5173;
const PID_FILE = `${SANDBOX_SCRATCH_ROOT}/artifact-preview.pid`;
const LOG_FILE = `${SANDBOX_SCRATCH_ROOT}/artifact-preview.log`;
const MAX_LOG_CHARS = 4_000;

const STOP_SCRIPT =
  'if [ -f "$PID_FILE" ]; then read -r pid < "$PID_FILE"; kill -- "-$pid" 2>/dev/null || true; rm -f "$PID_FILE"; fi';
const START_SCRIPT =
  'mkdir -p "${PID_FILE%/*}"; setsid nohup pnpm dev:preview > "$LOG_FILE" 2>&1 < /dev/null & echo "$!" > "$PID_FILE"';
const POLL_SCRIPT =
  'read -r pid < "$PID_FILE" || exit 3; kill -0 "$pid" 2>/dev/null || exit 3; curl --silent --output /dev/null --max-time 5 --header "$SECRET_HEADER" --write-out "%{http_code}" "http://127.0.0.1:$PORT/" || true';

type ServerApp = Pick<AppContext, "config">;

export type PreviewServerPoll = "answers" | "exited" | "starting";

function sh(
  workspace: SandboxWorkspace,
  cwd: string,
  script: string,
  env: Record<string, string>,
) {
  return workspace.runCommand({
    args: ["-c", script],
    cmd: "sh",
    cwd,
    env: { ...env, LOG_FILE, PID_FILE },
    timeoutMs: GIT_TIMEOUT_MS,
  });
}

export async function startPreviewServer(
  app: ServerApp,
  workspace: SandboxWorkspace,
  args: { cwd: string; domain: string; sandboxId: string; slug: string },
): Promise<void> {
  const secret = artifactPreviewSecret(app, args);
  const host = new URL(artifactPreviewUrl(args.domain, args.slug)).host;
  await sh(workspace, args.cwd, STOP_SCRIPT, {});
  const dashboard = commentsDashboardOrigin(app);
  await sh(workspace, args.cwd, START_SCRIPT, {
    JUNIOR_PREVIEW_HOST: host,
    JUNIOR_PREVIEW_SECRET: secret,
    ...(dashboard ? { JUNIOR_DASHBOARD_ORIGIN: dashboard } : undefined),
  });
}

export function commentsDashboardOrigin(app: ServerApp): string | undefined {
  const dashboard = URL.parse(app.config.deployment.baseUrl ?? "");
  return dashboard?.protocol === "https:" ? dashboard.origin : undefined;
}

export async function checkoutExists(
  workspace: SandboxWorkspace,
  cwd: string,
): Promise<boolean> {
  const result = await workspace.runCommand({
    args: ["-f", `${cwd}/package.json`],
    cmd: "test",
    timeoutMs: GIT_TIMEOUT_MS,
  });
  return result.exitCode === 0;
}

export async function pollPreviewServer(
  app: ServerApp,
  workspace: SandboxWorkspace,
  args: { sandboxId: string; slug: string },
): Promise<PreviewServerPoll> {
  const poll = await sh(workspace, "/", POLL_SCRIPT, {
    PORT: String(DEV_SERVER_PORT),
    SECRET_HEADER: `${PREVIEW_SECRET_HEADER}: ${artifactPreviewSecret(app, args)}`,
  });
  if (poll.exitCode === 3) return "exited";
  return /^[23]\d\d$/.test(poll.stdout.trim()) ? "answers" : "starting";
}

export async function previewServerLog(
  workspace: SandboxWorkspace,
): Promise<string> {
  const log = await workspace.readFileToBuffer({ path: LOG_FILE });
  return log?.toString("utf8").trim().slice(-MAX_LOG_CHARS) || "(no output)";
}
