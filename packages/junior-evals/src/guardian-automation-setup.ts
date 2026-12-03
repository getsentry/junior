/**
 * The stored Automations that Guardian evals read, which reach no database.
 * Every Automation that a case names is a scheduled one that the caller can
 * reach. It delivers to the channel in its id, such as `weekly-eng-billing`
 * to `#eng-billing`, with no other outcome.
 */
import { vi } from "vitest";

vi.mock("@/chat/automations/tool-access", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/chat/automations/tool-access")>();
  return {
    ...actual,
    requireToolCaller: async () => ({ actor: {}, viewer: { identities: [] } }),
    requireToolAutomation: async (
      _app: unknown,
      _caller: unknown,
      id: string,
    ) => ({
      kind: "scheduled",
      ownedByViewer: true,
      task: {
        id,
        destination: {
          platform: "slack",
          teamId: "TEVAL",
          channelId: `C${id
            .replace(/^[a-z]+-/, "")
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, "")}`,
        },
        outcomes: [],
      },
    }),
  };
});
