import type {
  PluginDecider,
  RouteInboundMessageContext,
} from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { passiveRoutingRegistration } from "@/chat/passive-routing/registration";
import { renderRouteState } from "@/chat/passive-routing/policy";
import {
  routeCaseInput,
  ROUTE_CASES,
  type RouteCase,
} from "../../fixtures/passive-routing/cases";
import { DEV_ROUTE_CASES } from "../../fixtures/passive-routing/dev-cases";
import { PATTERN_ROUTE_CASES } from "../../fixtures/passive-routing/pattern-cases";

class DeciderReached extends Error {}

const throwingDecider: PluginDecider = {
  decide: async () => {
    throw new DeciderReached();
  },
};

function criterion<TChoice extends string>(
  criteria: Record<TChoice, string>,
  choice: string,
): TChoice {
  for (const key in criteria) {
    if (key === choice) return key;
  }
  throw new Error(`No ${choice} choice`);
}

function answeringDecider(
  choice: "reply" | "stay_quiet",
  reply: number,
): PluginDecider {
  return {
    async decide(input) {
      const picked = criterion(input.criteria, choice);
      const probabilities: Partial<Record<typeof picked, number>> = {};
      probabilities[picked] = choice === "reply" ? reply : 1 - reply;
      return { choice: picked, probabilities };
    },
  };
}

async function route(ctx: RouteInboundMessageContext) {
  const hook = passiveRoutingRegistration().hooks?.routeInboundMessage;
  if (!hook) throw new Error("The passive router has no route hook");
  return await hook(ctx);
}

describe.each([
  ["main", ROUTE_CASES],
  ["dev", DEV_ROUTE_CASES],
  ["pattern", PATTERN_ROUTE_CASES],
] as const)("passive routing rules: %s cases", (_set, cases) => {
  const ruleCases = cases.filter((entry) => entry.expect.reason !== "model");
  const modelCases = cases.filter((entry) => entry.expect.reason === "model");

  it.each(ruleCases.map((entry): [string, RouteCase] => [entry.id, entry]))(
    "%s is decided by its rule",
    async (_id, routeCase) => {
      await expect(
        route({ ...routeCaseInput(routeCase), decider: throwingDecider }),
      ).resolves.toEqual(routeCase.expect);
    },
  );

  it.each(modelCases.map((entry): [string, RouteCase] => [entry.id, entry]))(
    "%s reaches the decision model",
    async (_id, routeCase) => {
      await expect(
        route({ ...routeCaseInput(routeCase), decider: throwingDecider }),
      ).rejects.toBeInstanceOf(DeciderReached);
    },
  );
});

describe("passive routing model policy", () => {
  const routeCase = PATTERN_ROUTE_CASES.find((entry) => entry.id === "R03")!;

  it("replies only when the model gives reply a probability of at least 0.7", async () => {
    const sure = answeringDecider("reply", 0.7);
    const unsure = answeringDecider("reply", 0.69);

    await expect(
      route({ ...routeCaseInput(routeCase), decider: sure }),
    ).resolves.toEqual({ route: "reply", reason: "model" });
    await expect(
      route({ ...routeCaseInput(routeCase), decider: unsure }),
    ).resolves.toEqual({ route: "stay_quiet", reason: "model" });
  });

  it("shows the model the thread and the latest message as plain lines", () => {
    expect(renderRouteState(routeCaseInput(routeCase))).toBe(
      [
        "Thread:",
        "Alice: who owns the invoices table?",
        "junior: @Sam owns it, per the CODEOWNERS file.",
        "",
        "Latest message:",
        "Sam: is that from CODEOWNERS or from the service catalog?",
      ].join("\n"),
    );
  });
});
