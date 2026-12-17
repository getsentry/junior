import fs from "node:fs";
import path from "node:path";
import {
  createDefaultEnvFileLoader,
  createEnvFileLoader,
} from "../../src/env/files";

const ENV_FILES = [".env", ".env.local", ".env.test", ".env.test.local"];

export interface JuniorTestEnvOptions {
  env: NodeJS.ProcessEnv;
  packageRoots: string[];
  workspaceRoot: string;
}

export function loadJuniorTestEnvFiles(options: JuniorTestEnvOptions): void {
  const { env } = options;
  const applyDefaultEnvFile = createDefaultEnvFileLoader(env);
  const applyEnvFile = createEnvFileLoader(env);
  const roots = [
    path.resolve(options.workspaceRoot, "apps/example"),
    options.workspaceRoot,
    ...options.packageRoots,
  ];
  const seen = new Set<string>();

  for (const root of roots) {
    const absoluteRoot = path.resolve(root);
    if (seen.has(absoluteRoot)) {
      continue;
    }
    seen.add(absoluteRoot);

    const examplePath = path.resolve(absoluteRoot, ".env.example");
    if (fs.existsSync(examplePath)) {
      applyDefaultEnvFile(examplePath);
    }

    for (const envFile of ENV_FILES) {
      const absolutePath = path.resolve(absoluteRoot, envFile);
      if (!fs.existsSync(absolutePath)) {
        continue;
      }
      applyEnvFile(absolutePath);
    }
  }

  env["JUNIOR_ENCRYPTION_KEYS"] =
    "test:Wywm9DZHe0QkHOXon30I5fklwG0gdqLAzMViptFlvtI,test-old:yzdMjBLutb3SqjtwO1Lm3Cr2wN7FSGG8tzlRjvJc8Xg";
  env["JUNIOR_ENCRYPTION_KEY_ID"] = "test";
}
