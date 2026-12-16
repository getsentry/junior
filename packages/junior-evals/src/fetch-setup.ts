import { beforeEach, onTestFinished } from "vitest";
import { installEvalAiGatewayDispatcher } from "./eval-ai-gateway-dispatcher";
import { useGlobalDispatcherForFetch } from "./proxy-dispatcher";

beforeEach(() => {
  useGlobalDispatcherForFetch();
  onTestFinished(installEvalAiGatewayDispatcher());
});
