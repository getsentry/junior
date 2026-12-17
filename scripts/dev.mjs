import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvFiles } from "./lib/load-env-files.mjs";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(scriptsDir, "..");
const devServer = path.join(scriptsDir, "dev-server.mjs");

const env = { ...process.env };
loadEnvFiles([workspaceRoot, path.join(workspaceRoot, "apps", "example")], {
  env,
});

if (env.SENTRY_SPOTLIGHT?.trim()) {
  await import(devServer);
} else {
  const openLocalUi = env.OPEN_SPOTLIGHT_WEB?.trim() === "1";
  const wrapper = spawn(
    path.join(workspaceRoot, "node_modules", ".bin", "sentry"),
    [
      "local",
      "run",
      ...(openLocalUi ? ["--open"] : []),
      "--session",
      "junior",
      "--",
      process.execPath,
      devServer,
      ...process.argv.slice(2),
    ],
    { cwd: workspaceRoot, stdio: "inherit" },
  );
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => wrapper.kill(signal));
  }
  wrapper.on("exit", (code, signal) => {
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 1);
  });
}
