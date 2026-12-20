import { describe, expect, it } from "vitest";
import {
  connectMcpTools,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import { useAppContext } from "../../../../fixtures/app-context";

useAppContext();

describe("getCurrentUser MCP tool", () => {
  it("returns the email of the signed-in User", async () => {
    const call = await connectMcpTools();

    const result = await call("getCurrentUser", {});

    expect(result.structuredContent).toEqual({ email: MCP_TEST_VIEWER });
  });
});
