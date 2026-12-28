import { describe, expect, it } from "vitest";
import { getConfigDefaults } from "@/chat/configuration/defaults";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

describe("install config defaults", () => {
  it("returns an empty object when no defaults are set", () => {
    const configured = useConfig(testApp());
    expect(getConfigDefaults(configured)).toEqual({});
  });

  it("stores and retrieves defaults", () => {
    const configured = useConfig(testApp(), {
      configDefaults: { "sentry.org": "sentry", "github.repo": "myorg/repo" },
    });
    expect(getConfigDefaults(configured)).toEqual({
      "sentry.org": "sentry",
      "github.repo": "myorg/repo",
    });
  });

  it("rejects null defaults", () => {
    expect(() => useConfig(testApp(), { configDefaults: null })).toThrow(
      "configDefaults must be an object keyed by plugin config key",
    );
  });

  it("rejects array defaults", () => {
    expect(() => useConfig(testApp(), { configDefaults: [] })).toThrow(
      "configDefaults must be an object keyed by plugin config key",
    );
  });

  it("does not share nested input values", () => {
    const input = {
      "sentry.org": { slug: "sentry" },
    };
    const configured = useConfig(testApp(), { configDefaults: input });
    input["sentry.org"].slug = "changed";
    expect(getConfigDefaults(configured)["sentry.org"]).toEqual({
      slug: "sentry",
    });
  });

  it("does not expose nested mutable defaults", () => {
    const configured = useConfig(testApp(), {
      configDefaults: { "sentry.org": { slug: "sentry" } },
    });
    (getConfigDefaults(configured)["sentry.org"] as { slug: string }).slug =
      "changed";
    expect(getConfigDefaults(configured)["sentry.org"]).toEqual({
      slug: "sentry",
    });
  });
});
