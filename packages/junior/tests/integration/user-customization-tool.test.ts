import type { AppContext } from "@/app/context";
import { describe, expect, it } from "vitest";
import { turnBehavior } from "@/threads/kind-behavior";
import { createLocalSource, type Identity } from "@sentry/junior-plugin-api";
import { readUserCustomization } from "@/chat/identities/customization";
import { resolveViewerUser } from "@/chat/identities/viewer";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import { createTools } from "@/app/tool-support/create-tools";
import { createToolState } from "@/chat/tool-runtime/tool-state";
import { createAgentOperationTool } from "@/chat/tools/operation";
import { saveUserCustomizationOperation } from "@/api/user-customization/operations";
import { SUITE_EXPERIMENTAL } from "../fixtures/suite-experimental";
import { patchConfig } from "../fixtures/config";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const THREAD_ID = "local:user-customization:current";
const IDENTITY: Identity = {
  id: "identity-1",
  provider: "slack",
  providerSubjectId: "U123",
};

function context(
  appContext: AppContext,
  overrides: Partial<ToolRuntimeContext<AppContext>> = {},
): ToolRuntimeContext<AppContext> {
  return {
    threadId: THREAD_ID,
    destination: { platform: "local", threadId: THREAD_ID },
    source: createLocalSource(THREAD_ID),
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
  } as ToolRuntimeContext<AppContext>;
}

async function updateCustomization(
  runtime: ToolRuntimeContext<AppContext>,
  customization: string,
): Promise<unknown> {
  const tool = createAgentOperationTool(
    saveUserCustomizationOperation,
    runtime,
  );
  if (!tool.execute || !tool.prepareArguments) {
    throw new Error("saveUserCustomization is missing");
  }
  return await tool.execute(tool.prepareArguments({ customization }), {});
}

describe("user customization tool", () => {
  it("exists only when the app opts in, and never for child agents", () => {
    const toolNames = (runtime: ToolRuntimeContext<AppContext>): string[] =>
      Object.keys(
        createTools([], {}, runtime, { toolState: createToolState() }),
      );
    expect(toolNames(context(testApp()))).not.toContain(
      "saveUserCustomization",
    );

    const configured = patchConfig(testApp(), {
      experimental: {
        ...SUITE_EXPERIMENTAL,
        "user-customization": true,
      },
    });
    expect(toolNames(context(configured))).toContain("saveUserCustomization");
    expect(
      toolNames(
        context(configured, {
          parentThreadId: "local:user-customization:parent",
          turnTools: turnBehavior({
            kind: "task",
            hasParent: true,
            personInput: false,
          }).tools,
        }),
      ),
    ).not.toContain("saveUserCustomization");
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
