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
