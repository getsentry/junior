import { X509Certificate } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { loadEgressCa } from "@/chat/sandbox/docker/certificates";

vi.mock("node:crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:crypto")>()),
  randomBytes: (size: number) => Buffer.alloc(size),
}));

it("issues a parseable certificate when the random serial starts with zero bytes", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "junior-egress-ca-"));
  onTestFinished(() => rm(dir, { recursive: true }));

  const { certPem } = await loadEgressCa(dir);

  expect(new X509Certificate(certPem).serialNumber).toHaveLength(32);
});
