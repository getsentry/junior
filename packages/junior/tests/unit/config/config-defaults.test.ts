import { describe, expect, it } from "vitest";
import { getConfigDefaults } from "@/chat/configuration/defaults";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";
import { getAppContext } from "@/app/context";

useAppContext();

describe("install config defaults", () => {
  it("returns an empty object when no defaults are set", () => {
    useConfig(getAppContext());
    expect(getConfigDefaults(getAppContext())).toEqual({});
  });

  it("stores and retrieves defaults", () => {
    useConfig(getAppContext(), {
      configDefaults: { "sentry.org": "sentry", "github.repo": "myorg/repo" },
    });
    expect(getConfigDefaults(getAppContext())).toEqual({
      "sentry.org": "sentry",
      "github.repo": "myorg/repo",
    });
  });

  it("stores unregistered plugin config keys", () => {
    useConfig(getAppContext(), { configDefaults: { "unknown.key": "value" } });

    expect(getConfigDefaults(getAppContext())).toEqual({
      "unknown.key": "value",
    });
  });

  it("rejects null defaults", () => {
    expect(() => useConfig(getAppContext(), { configDefaults: null })).toThrow(
      "configDefaults must be an object keyed by plugin config key",
    );
  });

  it("rejects array defaults", () => {
    expect(() => useConfig(getAppContext(), { configDefaults: [] })).toThrow(
      "configDefaults must be an object keyed by plugin config key",
    );
  });

  it("does not mutate the input object", () => {
    const input = { "sentry.org": "sentry" };
    useConfig(getAppContext(), { configDefaults: input });
    input["sentry.org"] = "changed";
    expect(getConfigDefaults(getAppContext())["sentry.org"]).toBe("sentry");
  });

  it("does not share nested input values", () => {
    const input = {
      "sentry.org": { slug: "sentry" },
    };
    useConfig(getAppContext(), { configDefaults: input });
    input["sentry.org"].slug = "changed";
    expect(getConfigDefaults(getAppContext())["sentry.org"]).toEqual({
      slug: "sentry",
    });
  });

  it("does not expose mutable defaults", () => {
    useConfig(getAppContext(), { configDefaults: { "sentry.org": "sentry" } });
    getConfigDefaults(getAppContext())["sentry.org"] = "changed";
    expect(getConfigDefaults(getAppContext())["sentry.org"]).toBe("sentry");
  });

  it("does not expose nested mutable defaults", () => {
    useConfig(getAppContext(), {
      configDefaults: { "sentry.org": { slug: "sentry" } },
    });
    (
      getConfigDefaults(getAppContext())["sentry.org"] as { slug: string }
    ).slug = "changed";
    expect(getConfigDefaults(getAppContext())["sentry.org"]).toEqual({
      slug: "sentry",
    });
  });
});
