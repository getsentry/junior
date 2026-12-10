import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { artifactFileKey, uploadArtifactFiles } from "@/artifacts/upload";
import { createMemoryAttachmentStorage } from "@/chat/attachments/memory";

const text = (value: string) => new TextEncoder().encode(value);
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

describe("uploadArtifactFiles", () => {
  it("stores each distinct file once and returns the manifest", async () => {
    const storage = createMemoryAttachmentStorage();
    const manifest = await uploadArtifactFiles({
      files: [
        { path: "index.html", body: text("<!doctype html>") },
        { path: "assets/index-abc123.js", body: text("export {}") },
        { path: "assets/copy-of-index.js", body: text("export {}") },
        { path: "assets/logo.bin", body: text("raw") },
      ],
      slug: "guardian-decisions-x7k2",
      storage,
    });

    expect(manifest).toEqual({
      "index.html": {
        bytes: 15,
        contentType: "text/html; charset=utf-8",
        sha256: sha256("<!doctype html>"),
      },
      "assets/index-abc123.js": {
        bytes: 9,
        contentType: "text/javascript; charset=utf-8",
        sha256: sha256("export {}"),
      },
      "assets/copy-of-index.js": {
        bytes: 9,
        contentType: "text/javascript; charset=utf-8",
        sha256: sha256("export {}"),
      },
      "assets/logo.bin": {
        bytes: 3,
        contentType: "application/octet-stream",
        sha256: sha256("raw"),
      },
    });
    expect([...storage.objects.keys()].sort()).toEqual(
      ["<!doctype html>", "export {}", "raw"]
        .map((body) => artifactFileKey("guardian-decisions-x7k2", sha256(body)))
        .sort(),
    );
  });

  it("refuses a build output it must not serve, before storing anything", async () => {
    const storage = createMemoryAttachmentStorage();
    const upload = (files: { path: string; body: Uint8Array }[]) =>
      uploadArtifactFiles({ files, slug: "demo", storage });
    const index = { path: "index.html", body: text("<html>") };

    await expect(
      upload([index, { path: "../escape.js", body: text("x") }]),
    ).rejects.toMatchObject({ reason: "artifact_path_invalid" });
    await expect(
      upload([index, { path: ".env", body: text("SECRET=1") }]),
    ).rejects.toMatchObject({ reason: "artifact_path_invalid" });
    await expect(
      upload([
        index,
        { path: "big.js", body: new Uint8Array(5 * 1024 * 1024 + 1) },
      ]),
    ).rejects.toMatchObject({ reason: "artifact_file_too_large" });
    await expect(
      upload([{ path: "assets/app.js", body: text("x") }]),
    ).rejects.toMatchObject({ reason: "artifact_index_missing" });
    expect(storage.objects.size).toBe(0);
  });
});
