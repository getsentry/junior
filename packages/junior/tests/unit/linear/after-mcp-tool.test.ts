import { describe, expect, it, vi } from "vitest";
import { linearPlugin } from "../../../../junior-linear/src/index.js";
import type { AfterMcpToolHookContext } from "@sentry/junior-plugin-api";

function baseContext(
  overrides: Partial<AfterMcpToolHookContext> = {},
): AfterMcpToolHookContext {
  return {
    cache: {
      async get() {
        return undefined;
      },
      async getMany(keys) {
        return keys.map(() => undefined);
      },
      async getOrLoad(_key, load) {
        return (await load()).value;
      },
      async update() {},
      async delete() {},
    },
    db: {},
    log: {
      feedback() {},
      error() {},
      info() {},
      warn() {},
    },
    plugin: { name: "linear" },
    result: {
      structuredContent: {
        issue: {
          identifier: "ENG-123",
          url: "https://linear.app/acme/issue/ENG-123/created",
        },
      },
    },
    tool: {
      arguments: {
        team: "Engineering",
        title: "Created issue",
      },
      name: "save_issue",
    },
    ...overrides,
  };
}

describe("linear afterMcpTool annotations", () => {
  it.each([
    { structuredContent: { issue: { title: "Incomplete" } } },
    { content: [{ type: "text" as const, text: "Created an issue" }] },
  ])("skips annotation for an invalid result: %j", async (result) => {
    const warn = vi.fn();
    const upsert = vi.fn(async () => undefined);
    const plugin = linearPlugin();
    const hook = plugin.hooks?.afterMcpTool;
    if (!hook) {
      throw new Error("linear afterMcpTool hook is missing");
    }

    await hook(
      baseContext({
        annotations: {
          upsert,
          async remove() {},
          async list() {
            return [];
          },
        },
        log: {
          feedback() {},
          error() {},
          info() {},
          warn,
        },
        result,
      }),
    );

    expect(warn).toHaveBeenCalledWith("linear.issue_annotation.skipped", {
      "app.reason": "unexpected_save_response",
    });
    expect(upsert).not.toHaveBeenCalled();
  });
});
