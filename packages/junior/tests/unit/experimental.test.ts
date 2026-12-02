import { describe, expect, it } from "vitest";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { useConfig } from "../fixtures/config";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

describe("experimental features", () => {
  it("defaults experimental features off", () => {
    const configured = useConfig(testApp(), { experimental: undefined });
    expect(isExperimentalFeatureEnabled(configured, "passive-routing")).toBe(
      false,
    );
  });

  it("enables features from createApp-style config", () => {
    const configured = useConfig(testApp(), {
      experimental: { "passive-routing": true },
    });
    expect(isExperimentalFeatureEnabled(configured, "passive-routing")).toBe(
      true,
    );
  });

  it("treats explicit false as disabled", () => {
    const configured = useConfig(testApp(), {
      experimental: { "passive-routing": false },
    });
    expect(isExperimentalFeatureEnabled(configured, "passive-routing")).toBe(
      false,
    );
  });

  it("rejects unknown experimental feature keys from app config", () => {
    expect(() =>
      useConfig(testApp(), {
        experimental: {
          widgets: true,
        },
      }),
    ).toThrow("experimental.widgets is not a known experimental feature");
  });
});
