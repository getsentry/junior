import { afterEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { signQueueMessage, verifyQueueMessage } from "@/chat/queue/sign";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";
import { getAppContext } from "@/app/context";

useAppContext();

const schema = z.object({ id: z.string().min(1) }).strict();
const config = {
  context: "test.queue.v1",
  maxAgeMs: 100,
  schema,
  signatureVersion: "v1" as const,
  parts: (message: { id: string }) => [message.id],
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("queue sign", () => {
  it("signs valid messages and rejects changed, expired, or malformed messages", () => {
    useConfig(getAppContext(), { secrets: { juniorSecret: "test-secret" } });
    const signed = signQueueMessage(
      getAppContext().config.secrets.juniorSecret,
      config,
      { id: "job-1" },
      1_000,
    );

    expect(
      verifyQueueMessage(
        getAppContext().config.secrets.juniorSecret,
        config,
        signed,
        1_050,
      ),
    ).toEqual({
      status: "verified",
      message: { id: "job-1" },
    });
    expect(
      verifyQueueMessage(
        getAppContext().config.secrets.juniorSecret,
        config,
        { ...signed, id: "job-2" },
        1_050,
      ),
    ).toEqual({
      status: "rejected",
      reason: "signature_mismatch",
    });
    expect(
      verifyQueueMessage(
        getAppContext().config.secrets.juniorSecret,
        config,
        signed,
        1_101,
      ),
    ).toEqual({
      status: "rejected",
      reason: "expired",
    });
    expect(
      verifyQueueMessage(
        getAppContext().config.secrets.juniorSecret,
        config,
        { ...signed, unexpected: true },
        1_050,
      ),
    ).toEqual({
      status: "rejected",
      reason: "malformed",
    });
  });

  it("reports unavailable verification dependencies", () => {
    useConfig(getAppContext(), { secrets: { juniorSecret: "test-secret" } });
    const signed = signQueueMessage(
      getAppContext().config.secrets.juniorSecret,
      config,
      { id: "job-1" },
      1_000,
    );

    expect(
      verifyQueueMessage(
        getAppContext().config.secrets.juniorSecret,
        config,
        signed,
        Number.NaN,
      ),
    ).toEqual({
      status: "unavailable",
      reason: "invalid_clock",
    });
    vi.stubEnv("JUNIOR_SECRET", undefined);
    useConfig(getAppContext());
    expect(
      verifyQueueMessage(
        getAppContext().config.secrets.juniorSecret,
        config,
        signed,
        1_050,
      ),
    ).toEqual({
      status: "unavailable",
      reason: "missing_secret",
    });
  });
});
