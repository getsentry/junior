import { describe, expect, it } from "vitest";
import { createSpace } from "@/chat/spaces/store";
import {
  connectMcpTools,
  MCP_TEST_OTHER_VIEWER,
  MCP_TEST_VIEWER,
} from "../../../../fixtures/mcp-http";
import { signedInViewer } from "../../../../fixtures/user";
import { useAppContext } from "../../../../fixtures/app-context";

const testApp = useAppContext();

async function seedSpace(email: string) {
  return await createSpace(testApp(), {
    creator: await signedInViewer(testApp(), email),
    name: "Warden",
    instructions: null,
    visibility: "public",
  });
}

describe("updateSpace MCP tool", () => {
  it("renames a member's Space and keeps its ID", async () => {
    const call = await connectMcpTools();
    const space = await seedSpace(MCP_TEST_VIEWER);

    const result = await call("updateSpace", {
      spaceId: space.id,
      name: "Warden Plugins",
      instructions: "Be brief.",
    });

    expect(result.structuredContent).toMatchObject({
      id: space.id,
      name: "Warden Plugins",
      instructions: "Be brief.",
    });
  });

  it("refuses a Space that the viewer is not a member of", async () => {
    const call = await connectMcpTools();
    const space = await seedSpace(MCP_TEST_OTHER_VIEWER);

    const result = await call("updateSpace", {
      spaceId: space.id,
      name: "Mine now",
    });

    expect(result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Join the Space to change it." }],
    });
  });
});
