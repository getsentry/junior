import type { AppContext } from "@/app/context-types";
import { readSandboxEgressSignals } from "@/chat/sandbox/egress/session";

export async function recordedEgressSignals(
  app: Pick<AppContext, "state">,
  egressId: string,
) {
  return await readSandboxEgressSignals(app, egressId, {
    startedAtMs: 0,
    endedAtMs: Date.now(),
  });
}
