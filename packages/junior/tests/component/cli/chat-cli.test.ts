import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_USAGE, runChat } from "@/cli/chat";

const ORIGINAL_DATABASE_URL = process.env["DATABASE_URL"];
const ORIGINAL_CWD = process.cwd();

describe("chat cli", () => {
  afterEach(() => {
    process.chdir(ORIGINAL_CWD);
    restoreEnv("DATABASE_URL", ORIGINAL_DATABASE_URL);
  });

  it("returns usage for invalid argument forms", async () => {
    const lines: string[] = [];
    const io = {
      error: (line: string) => {
        lines.push(line);
      },
      input: process.stdin,
      output: process.stdout,
      write: () => undefined,
    };

    expect(await runChat(["--once"], io)).toBe(1);
    expect(await runChat(["--conversation"], io)).toBe(1);
    expect(await runChat(["-p"], io)).toBe(1);
    expect(await runChat(["unexpected"], io)).toBe(1);
    expect(await runChat(["--engine", "core"], io)).toBe(1);
    expect(await runChat(["--engine", "core", "-p"], io)).toBe(1);
    expect(await runChat(["--engine", "other", "-p", "hi"], io)).toBe(1);

    expect(lines).toEqual(Array.from({ length: 7 }, () => CHAT_USAGE));
  });

  it("fails local chat for hook plugins when database access fails", async () => {
    delete process.env["DATABASE_URL"];
    const tempDir = mkdtempSync(path.join(tmpdir(), "junior-chat-plugins-"));
    writeFileSync(
      path.join(tempDir, "plugins.mjs"),
      `export const plugins = {
  packageNames: [],
  registrations: [
    {
      manifest: {
        name: "hook-plugin",
        displayName: "Hook Plugin",
        description: "Hook-backed local chat test plugin",
      },
      hooks: {},
    },
  ],
};
`,
    );
    process.chdir(tempDir);

    try {
      const io = {
        error: vi.fn(),
        input: process.stdin,
        output: process.stdout,
        write: vi.fn(),
      };

      expect(await runChat(["-p", "hello"], io)).toBe(1);
      expect(io.error).toHaveBeenCalledWith("DATABASE_URL is required");
    } finally {
      process.chdir(ORIGINAL_CWD);
      rmSync(tempDir, { force: true, recursive: true });
    }
  });

  it("fails local chat for unresolved plugin packages", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "junior-chat-plugins-"));
    writeFileSync(
      path.join(tempDir, "plugins.mjs"),
      `export const plugins = {
  packageNames: ["@sentry/junior-missing-plugin"],
  registrations: [],
};
`,
    );
    process.chdir(tempDir);

    try {
      const io = {
        error: vi.fn(),
        input: process.stdin,
        output: process.stdout,
        write: vi.fn(),
      };

      expect(await runChat(["-p", "hello"], io)).toBe(1);
      expect(io.error).toHaveBeenCalledWith(
        expect.stringContaining(
          'Plugin package "@sentry/junior-missing-plugin" was configured but could not be resolved',
        ),
      );
    } finally {
      process.chdir(ORIGINAL_CWD);
      rmSync(tempDir, { force: true, recursive: true });
    }
  });
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}
