import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buffer } from "node:stream/consumers";

const REPOSITORY = "getsentry/junior";
const FIX_BRANCH = "fix/cache-refresh";
const SMART_HTTP_ROUTE =
  /^\/getsentry\/junior(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/;
const GIT_CONFIG = [
  "core.hooksPath=/dev/null",
  "user.email=eval@example.com",
  "user.name=Eval",
];
const HEADER_END = "\r\n\r\n";

let root: string | undefined;

export function resetTestGitHubGitFixture(): void {
  if (root) rmSync(root, { recursive: true });
  root = undefined;
}

function createRepository(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "junior-github-git-"));
  const repository = path.join(directory, `${REPOSITORY}.git`);
  const checkout = path.join(directory, "checkout");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [...GIT_CONFIG.flatMap((setting) => ["-c", setting]), ...args],
      { cwd: directory, stdio: "ignore" },
    );
  const commitStatus = (status: string, message: string) => {
    writeFileSync(
      path.join(checkout, "src/status.ts"),
      `export const buildStatus = "${status}";\n`,
    );
    git("-C", checkout, "add", "src/status.ts");
    git("-C", checkout, "commit", "-m", message);
  };

  git("init", "-b", "main", checkout);
  mkdirSync(path.join(checkout, "src"));
  commitStatus("fixed", "feat: Add the build status");
  git("clone", "--bare", checkout, repository);
  git("-C", checkout, "switch", "-c", FIX_BRANCH);
  commitStatus("broken", "ref: Change the build status");
  git("-C", checkout, "push", repository, FIX_BRANCH);
  git("-C", repository, "config", "http.receivepack", "true");
  return directory;
}

export async function interceptTestGitHubGitHttp(
  request: Request,
  upstreamUrl: URL,
): Promise<Response | undefined> {
  const route = SMART_HTTP_ROUTE.exec(upstreamUrl.pathname)?.[1];
  if (upstreamUrl.hostname !== "github.com" || !route) return undefined;

  root ??= createRepository();
  const body = Buffer.from(await request.arrayBuffer());
  const backend = spawn("git", ["http-backend"], {
    env: {
      ...process.env,
      CONTENT_LENGTH: String(body.length),
      CONTENT_TYPE: request.headers.get("content-type") ?? "",
      GIT_HTTP_EXPORT_ALL: "1",
      GIT_PROJECT_ROOT: root,
      GIT_PROTOCOL: request.headers.get("git-protocol") ?? "",
      HTTP_CONTENT_ENCODING: request.headers.get("content-encoding") ?? "",
      PATH_INFO: `/${REPOSITORY}.git/${route}`,
      QUERY_STRING: upstreamUrl.search.slice(1),
      REQUEST_METHOD: request.method,
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  backend.stdin.end(body);
  const output = await buffer(backend.stdout);
  const headerEnd = output.indexOf(HEADER_END);
  if (headerEnd === -1) {
    throw new Error(`git http-backend gave no response for ${upstreamUrl}`);
  }
  const headers = new Headers(
    output
      .toString("latin1", 0, headerEnd)
      .split("\r\n")
      .map((line): [string, string] => {
        const colon = line.indexOf(":");
        return [line.slice(0, colon), line.slice(colon + 1).trim()];
      }),
  );
  const status = Number.parseInt(headers.get("status") ?? "200", 10);
  return new Response(output.subarray(headerEnd + HEADER_END.length), {
    headers,
    status,
  });
}
