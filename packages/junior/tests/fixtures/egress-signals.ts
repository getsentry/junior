// What a sandbox command that ran for the whole test would read from the
// signals that egress recorded.
import type { AppContext } from "@/app/context-types";
import { readSandboxEgressSignals } from "@/chat/sandbox/egress/session";

/** The egress signals recorded for `egressId` up to now. */
export async function recordedEgressSignals(
  app: Pick<AppContext, "state">,
  egressId: string,
) {
  return await readSandboxEgressSignals(app, egressId, {
    startedAtMs: 0,
    endedAtMs: Date.now(),
  });
}
