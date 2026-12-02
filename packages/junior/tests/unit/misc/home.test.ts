import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  builtInSkillsDir,
  listReferenceFiles,
  resolveAppPaths,
  resolveHomeDir,
} from "@/chat/discovery";

describe("home paths", () => {
  it("resolves skills and plugins from canonical app root", () => {
    expect(builtInSkillsDir()).toBe(path.resolve(process.cwd(), "skills"));
    expect(resolveAppPaths()).toEqual({
      cwd: process.cwd(),
      home: path.resolve(process.cwd(), "app"),
      skillRoots: [
        builtInSkillsDir(),
        path.resolve(process.cwd(), "app", "skills"),
      ],
      pluginRoots: [path.resolve(process.cwd(), "app", "plugins")],
    });
  });

  it("prefers candidate app roots with SOUL markers", async () => {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-home-dir-"),
    );
    const runtimeDistRoot = path.join(tempRoot, "runtime-dist");
    const projectRoot = path.join(tempRoot, "project-root");
    const runtimeApp = path.join(runtimeDistRoot, "app");
    const projectApp = path.join(projectRoot, "app");

    await fs.mkdir(runtimeApp, { recursive: true });
    await fs.mkdir(projectApp, { recursive: true });
    await fs.writeFile(path.join(projectApp, "SOUL.md"), "soul", "utf8");

    expect(
      resolveHomeDir(tempRoot, {
        projectRoots: [runtimeDistRoot, projectRoot],
      }),
    ).toBe(projectApp);
  });

  it("lists non-reserved .md files as reference files", async () => {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-home-ref-"),
    );
    const appDir = path.join(tempRoot, "app");
    await fs.mkdir(appDir, { recursive: true });
    await fs.writeFile(path.join(appDir, "SOUL.md"), "soul", "utf8");
    await fs.writeFile(path.join(appDir, "WORLD.md"), "world", "utf8");
    await fs.writeFile(path.join(appDir, "DESCRIPTION.md"), "desc", "utf8");
    await fs.writeFile(path.join(appDir, "ABOUT.md"), "legacy", "utf8");
    await fs.writeFile(path.join(appDir, "runbooks.md"), "runbooks", "utf8");
    await fs.writeFile(path.join(appDir, "api-surface.md"), "api docs", "utf8");
    // Directories with .md names should be ignored.
    await fs.mkdir(path.join(appDir, "skills"), { recursive: true });

    expect(listReferenceFiles(resolveHomeDir(tempRoot))).toEqual([
      path.join(appDir, "api-surface.md"),
      path.join(appDir, "runbooks.md"),
    ]);
  });

  it("treats WORLD.md as a valid app data marker", async () => {
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "junior-home-world-"),
    );
    const runtimeDistRoot = path.join(tempRoot, "runtime-dist");
    const projectRoot = path.join(tempRoot, "project-root");
    const runtimeApp = path.join(runtimeDistRoot, "app");
    const projectApp = path.join(projectRoot, "app");

    await fs.mkdir(runtimeApp, { recursive: true });
    await fs.mkdir(projectApp, { recursive: true });
    await fs.writeFile(path.join(projectApp, "WORLD.md"), "world", "utf8");

    expect(
      resolveHomeDir(tempRoot, {
        projectRoots: [runtimeDistRoot, projectRoot],
      }),
    ).toBe(projectApp);
  });
});
