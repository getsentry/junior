import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryAttachmentStorage } from "@/chat/attachments/memory";
import { createFileSync } from "@/chat/files/sync";
import { juniorFiles } from "@/db/schema";
import { localWorkspace } from "../fixtures/local-workspace";
import {
  createJuniorSqlFixture,
  type LocalJuniorSqlFixture,
} from "../fixtures/sql";

const CONVERSATION_ID = "slack:C-files:1";
const MIB = 1024 * 1024;

describe("conversation files", () => {
  let fixture: LocalJuniorSqlFixture;
  const roots: string[] = [];

  beforeEach(async () => {
    fixture = await createJuniorSqlFixture();
  });

  afterEach(async () => {
    await fixture.close();
    await Promise.all(
      roots
        .splice(0)
        .map((root) => fs.rm(root, { force: true, recursive: true })),
    );
  });

  /** A new, empty Sandbox. */
  async function newSandbox() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "junior-files-"));
    roots.push(root);
    const write = async (file: string, content: string | Buffer) => {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), content);
    };
    return { root, workspace: localWorkspace(root), write };
  }

  /** The run-scoped sync that Junior creates for each Run. */
  function newRun(storage: ReturnType<typeof createMemoryAttachmentStorage>) {
    return createFileSync({
      conversationId: CONVERSATION_ID,
      db: fixture.sql,
      storage,
    });
  }

  async function rows() {
    return await fixture.sql
      .db()
      .select({
        deleteRequestedAt: juniorFiles.deleteRequestedAt,
        path: juniorFiles.path,
        visibility: juniorFiles.visibility,
      })
      .from(juniorFiles)
      .where(eq(juniorFiles.conversationId, CONVERSATION_ID))
      .orderBy(juniorFiles.path);
  }

  it("restores saved files in a new Sandbox and forgets deleted ones", async () => {
    const storage = createMemoryAttachmentStorage();
    const first = await newSandbox();
    const firstRun = newRun(storage);
    await firstRun.restore(first.workspace);
    // No files directory yet: nothing is listed or created.
    expect(await firstRun.afterToolCall("bash", first.workspace)).toBe(
      undefined,
    );
    await expect(fs.stat(path.join(first.root, "files"))).rejects.toThrow(
      "ENOENT",
    );

    await first.write("files/report.md", "# Report\n");
    await first.write("files/data/rows.json", "[1,2,3]");
    await first.write("files/copy.md", "# Report\n");
    await first.write("notes.txt", "outside the files directory");
    // Read-only tools do not save.
    await firstRun.afterToolCall("readFile", first.workspace);
    expect(await rows()).toEqual([]);

    expect(await firstRun.afterToolCall("bash", first.workspace)).toBe(
      undefined,
    );
    expect(await rows()).toEqual([
      { deleteRequestedAt: null, path: "copy.md", visibility: "conversation" },
      {
        deleteRequestedAt: null,
        path: "data/rows.json",
        visibility: "conversation",
      },
      {
        deleteRequestedAt: null,
        path: "report.md",
        visibility: "conversation",
      },
    ]);
    // Equal bytes share one stored object.
    expect(storage.objects.size).toBe(2);

    // Resuming the same Sandbox writes nothing back.
    const resumedRun = newRun(storage);
    await resumedRun.restore(first.workspace);
    expect(first.workspace.writes).toEqual([]);

    const second = await newSandbox();
    const secondRun = newRun(storage);
    await secondRun.restore(second.workspace);
    expect(
      await fs.readFile(path.join(second.root, "files/report.md"), "utf8"),
    ).toBe("# Report\n");
    expect(
      await fs.readFile(path.join(second.root, "files/data/rows.json"), "utf8"),
    ).toBe("[1,2,3]");
    // Paths from before the rename still reach the saved files.
    expect(
      await fs.readFile(path.join(second.root, "artifacts/report.md"), "utf8"),
    ).toBe("# Report\n");
    await expect(fs.stat(path.join(second.root, "notes.txt"))).rejects.toThrow(
      "ENOENT",
    );

    await fs.rm(path.join(second.root, "files/copy.md"));
    await second.write("files/report.md", "# Report v2\n");
    await secondRun.afterToolCall("writeFile", second.workspace);
    expect(
      (await rows()).map((row) => [row.path, row.deleteRequestedAt !== null]),
    ).toEqual([
      ["copy.md", true],
      ["data/rows.json", false],
      ["report.md", false],
    ]);

    const third = await newSandbox();
    await newRun(storage).restore(third.workspace);
    expect(
      (
        await fs.readdir(path.join(third.root, "files"), {
          recursive: true,
        })
      ).sort(),
    ).toEqual(["data", "data/rows.json", "report.md"]);
    expect(
      await fs.readFile(path.join(third.root, "files/report.md"), "utf8"),
    ).toBe("# Report v2\n");
  });

  it("skips files over the limits and links out of the directory, and says why", async () => {
    const storage = createMemoryAttachmentStorage();
    const sandbox = await newSandbox();
    const run = newRun(storage);
    await run.restore(sandbox.workspace);
    await sandbox.write("secret.txt", "outside");
    await sandbox.write("files/small.txt", "ok");
    await sandbox.write("files/big.bin", Buffer.alloc(11 * MIB));
    await fs.symlink(
      path.join(sandbox.root, "secret.txt"),
      path.join(sandbox.root, "files/link.txt"),
    );

    const note = await run.afterToolCall("bash", sandbox.workspace);

    expect(note).toContain("files/big.bin (larger than 10 MB)");
    expect(note).not.toContain("link.txt");
    expect((await rows()).map((row) => row.path)).toEqual(["small.txt"]);
    expect([...storage.objects.values()].map(String)).toEqual(["ok"]);
  });

  it("moves a resumed Sandbox's artifacts directory to files", async () => {
    const storage = createMemoryAttachmentStorage();
    const first = await newSandbox();
    const firstRun = newRun(storage);
    await firstRun.restore(first.workspace);
    await first.write("files/report.md", "# Report\n");
    await firstRun.afterToolCall("bash", first.workspace);

    // A Sandbox from before the rename keeps its files in artifacts/.
    const resumed = await newSandbox();
    await resumed.write("artifacts/report.md", "# Report\n");
    await resumed.write("artifacts/draft.md", "draft");
    await newRun(storage).restore(resumed.workspace);

    expect(
      (await fs.lstat(path.join(resumed.root, "artifacts"))).isSymbolicLink(),
    ).toBe(true);
    expect(
      await fs.readFile(path.join(resumed.root, "files/draft.md"), "utf8"),
    ).toBe("draft");
    expect(
      await fs.readFile(path.join(resumed.root, "artifacts/report.md"), "utf8"),
    ).toBe("# Report\n");
  });

  it("keeps the Sandbox usable and the saved files when a restore fails", async () => {
    const storage = createMemoryAttachmentStorage();
    const first = await newSandbox();
    const firstRun = newRun(storage);
    await firstRun.restore(first.workspace);
    await first.write("files/report.md", "# Report\n");
    await firstRun.afterToolCall("bash", first.workspace);

    const second = await newSandbox();
    const secondRun = createFileSync({
      conversationId: CONVERSATION_ID,
      db: fixture.sql,
      // Injected fault: attachment storage is unavailable for reads.
      storage: {
        ...storage,
        get: async () => {
          throw new Error("storage unavailable");
        },
      },
    });
    await secondRun.restore(second.workspace);

    expect(
      await secondRun.afterToolCall("readFile", second.workspace),
    ).toContain("could not be restored");
    await secondRun.afterToolCall("bash", second.workspace);
    expect(await rows()).toEqual([
      {
        deleteRequestedAt: null,
        path: "report.md",
        visibility: "conversation",
      },
    ]);
  });

  it("saves a same-size rewrite that keeps its old modification time", async () => {
    const storage = createMemoryAttachmentStorage();
    const first = await newSandbox();
    const run = newRun(storage);
    await run.restore(first.workspace);
    const file = path.join(first.root, "files/report.md");
    await first.write("files/report.md", "draft one");
    await run.afterToolCall("bash", first.workspace);
    const reference = path.join(first.root, "reference");
    execFileSync("touch", ["-r", file, reference]);

    // Like `cp -p`: new bytes, same size, old modification time.
    await fs.writeFile(file, "draft two");
    execFileSync("touch", ["-r", reference, file]);
    await run.afterToolCall("bash", first.workspace);

    const second = await newSandbox();
    await newRun(storage).restore(second.workspace);
    expect(
      await fs.readFile(path.join(second.root, "files/report.md"), "utf8"),
    ).toBe("draft two");
  });

  it("counts the bytes it reads against the total limit", async () => {
    const storage = createMemoryAttachmentStorage();
    const sandbox = await newSandbox();
    const workspace = localWorkspace(sandbox.root);
    // Injected fault: a background process grows each file after the listing.
    const growingWorkspace = {
      ...workspace,
      readFileToBuffer: async (input: { path: string }) => {
        await fs.writeFile(
          path.join(sandbox.root, input.path),
          Buffer.alloc(9 * MIB),
        );
        return await workspace.readFileToBuffer(input);
      },
    };
    const run = newRun(storage);
    await run.restore(growingWorkspace);
    for (const name of ["a", "b", "c", "d", "e", "f"]) {
      await sandbox.write(`files/${name}.bin`, "x");
    }

    const note = await run.afterToolCall("bash", growingWorkspace);

    expect(note).toContain("files/f.bin (over the 50 MB total limit)");
    expect((await rows()).map((row) => row.path)).toEqual([
      "a.bin",
      "b.bin",
      "c.bin",
      "d.bin",
      "e.bin",
    ]);
  });
});
