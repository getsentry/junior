import { describe, expect, it } from "vitest";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { useConfig } from "../fixtures/config";
import { useAppContext } from "../fixtures/app-context";
import { getAppContext } from "@/app/context";

useAppContext();

describe("experimental features", () => {
  it("defaults experimental features off", () => {
    useConfig(getAppContext(), { experimental: undefined });
    expect(
      isExperimentalFeatureEnabled(getAppContext(), "passive-routing"),
    ).toBe(false);
  });

  it("enables features from createApp-style config", () => {
    useConfig(getAppContext(), { experimental: { "passive-routing": true } });
    expect(
      isExperimentalFeatureEnabled(getAppContext(), "passive-routing"),
    ).toBe(true);
  });

  it("treats explicit false as disabled", () => {
    useConfig(getAppContext(), { experimental: { "passive-routing": false } });
    expect(
      isExperimentalFeatureEnabled(getAppContext(), "passive-routing"),
    ).toBe(false);
  });

  it("rejects unknown experimental feature keys from app config", () => {
    expect(() =>
      useConfig(getAppContext(), {
        experimental: {
          widgets: true,
        },
      }),
    ).toThrow("experimental.widgets is not a known experimental feature");
  });
});
