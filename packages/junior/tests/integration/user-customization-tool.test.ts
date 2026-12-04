import type { AppContext } from "@/app/context";
import { describe, expect, it } from "vitest";
import { turnBehavior } from "@/chat/conversations/kind-behavior";
import { createLocalSource, type Identity } from "@sentry/junior-plugin-api";
import { readUserCustomization } from "@/chat/identities/customization";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { createTools, createToolState } from "@/chat/tool-support/create-tools";
import { createUpdateUserCustomizationTool } from "@/chat/tools/user-customization";
import { SUITE_EXPERIMENTAL } from "../fixtures/suite-experimental";
import { patchConfig } from "../fixtures/config";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const CONVERSATION_ID = "local:user-customization:current";
const IDENTITY: Identity = {
  id: "identity-1",
  provider: "slack",
  providerSubjectId: "U123",
};

function context(
  appContext: AppContext,
  overrides: Partial<ToolRuntimeContext> = {},
): ToolRuntimeContext {
  return {
    conversationId: CONVERSATION_ID,
    destination: { platform: "local", conversationId: CONVERSATION_ID },
    source: createLocalSource(CONVERSATION_ID),
    egress: {
      async fetch() {
        return new Response("ok");
      },
    },
    workspace: {} as ToolRuntimeContext["workspace"],
    turnTools: turnBehavior({
      kind: "thread",
      hasParent: false,
      personInput: true,
    }).tools,
    app: appContext,
    ...overrides,
  } as ToolRuntimeContext;
}

async function updateCustomization(
  runtime: ToolRuntimeContext,
  customization: string,
): Promise<unknown> {
  const tool = createUpdateUserCustomizationTool(runtime);
  if (!tool.execute || !tool.prepareArguments) {
    throw new Error("updateUserCustomization is missing");
  }
  return await tool.execute(tool.prepareArguments({ customization }), {});
}

describe("user customization tool", () => {
  it("exists only when the app opts in, and never for child agents", () => {
    const toolNames = (runtime: ToolRuntimeContext): string[] =>
      Object.keys(
        createTools([], {}, runtime, { toolState: createToolState() }),
      );
    expect(toolNames(context(testApp()))).not.toContain(
      "updateUserCustomization",
    );

    const configured = patchConfig(testApp(), {
      experimental: {
        ...SUITE_EXPERIMENTAL,
        "user-customization": true,
      },
    });
    expect(toolNames(context(configured))).toContain("updateUserCustomization");
    expect(
      toolNames(
        context(configured, {
          parentConversationId: "local:user-customization:parent",
          turnTools: turnBehavior({
            kind: "task",
            hasParent: true,
            personInput: false,
          }).tools,
        }),
      ),
    ).not.toContain("updateUserCustomization");
  });

  it("replaces the current user's text and rejects people without a user", async () => {
    const configured = patchConfig(testApp(), {
      experimental: {
        ...SUITE_EXPERIMENTAL,
        "user-customization": true,
      },
    });
    const user = await resolveViewerUser(configured, "person@example.com");
    if (!user) throw new Error("missing user");
    const runtime = context(configured, {
      resolveActorIdentity: async () => ({ identity: IDENTITY, user }),
    });

    await updateCustomization(runtime, "Keep replies short.");
    expect(await readUserCustomization(configured, user.id)).toBe(
      "Keep replies short.",
    );
    await updateCustomization(runtime, "");
    expect(await readUserCustomization(configured, user.id)).toBeUndefined();

    await expect(
      updateCustomization(
        context(configured, {
          resolveActorIdentity: async () => ({ identity: IDENTITY }),
        }),
        "Keep replies short.",
      ),
    ).rejects.toBeInstanceOf(ToolInputError);
  });
});
