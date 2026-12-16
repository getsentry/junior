import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { routeByModel } from "@/chat/passive-routing/policy";
import { useAppContext } from "@junior-tests/fixtures/app-context";
import {
  ROUTE_ASSISTANT,
  ROUTE_CASES,
  type RouteCase,
} from "@junior-tests/fixtures/passive-routing/cases";
import { DEV_ROUTE_CASES } from "@junior-tests/fixtures/passive-routing/dev-cases";
import { PATTERN_ROUTE_CASES } from "@junior-tests/fixtures/passive-routing/pattern-cases";
import { describeEval } from "vitest-evals";
import { createPassiveRouteEvals } from "../../src/passive-route-harness";

const testApp = useAppContext({ env: { JUNIOR_BOT_NAME: ROUTE_ASSISTANT } });
const passiveRouteEvals = createPassiveRouteEvals(testApp);

const modelOnlyRouter: PluginRegistration = {
  manifest: {
    name: "model-only-routing",
    displayName: "Model-only routing",
    description: "Routes every message with the model, skipping the rules",
  },
  hooks: { routeInboundMessage: routeByModel },
};
const modelOnlyApp = useAppContext({
  env: { JUNIOR_BOT_NAME: ROUTE_ASSISTANT },
  plugins: [modelOnlyRouter],
});
const modelOnlyRouteEvals = createPassiveRouteEvals(modelOnlyApp);

function modelCases(cases: RouteCase[]) {
  return cases.filter((routeCase) => routeCase.expect.reason === "model");
}

describeEval("Passive Reply Routing", passiveRouteEvals, (it) => {
  for (const routeCase of modelCases(ROUTE_CASES)) {
    it(`${routeCase.id}: ${routeCase.note}`, async ({ run }) => {
      await run(routeCase);
    });
  }
});

describeEval("Passive Reply Routing dev set", passiveRouteEvals, (it) => {
  for (const routeCase of modelCases(DEV_ROUTE_CASES)) {
    it(`${routeCase.id}: ${routeCase.note}`, async ({ run }) => {
      await run(routeCase);
    });
  }
});

describeEval("Passive Reply Routing patterns", passiveRouteEvals, (it) => {
  for (const routeCase of modelCases(PATTERN_ROUTE_CASES)) {
    it(`${routeCase.id}: ${routeCase.note}`, async ({ run }) => {
      await run(routeCase);
    });
  }
});

describeEval(
  "Passive Reply Routing floor_taken cases, model only",
  modelOnlyRouteEvals,
  (it) => {
    const floorCases = [
      ...ROUTE_CASES,
      ...DEV_ROUTE_CASES,
      ...PATTERN_ROUTE_CASES,
    ].filter((routeCase) => routeCase.expect.reason === "floor_taken");
    for (const routeCase of floorCases) {
      it(`${routeCase.id}: ${routeCase.note}`, async ({ run }) => {
        await run({
          ...routeCase,
          expect: {
            route: routeCase.deserves ?? "stay_quiet",
            reason: "model",
          },
        });
      });
    }
  },
);
