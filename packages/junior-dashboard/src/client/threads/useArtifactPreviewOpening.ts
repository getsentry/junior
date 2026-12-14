import {
  artifactPreviewStartSchema,
  artifactPreviewStatusSchema,
} from "@sentry/junior/api/schema";
import { useEffect, useEffectEvent, useState } from "react";

import { fetchDashboardJson, post } from "../http";
import { useAppendThreadMessage } from "./queries";

/** Whether the panel can show the dev preview yet. */
export type ArtifactPreviewOpening = "opening" | "running" | "failed";

const POLL_INTERVAL_MS = 2_000;
// A dev server answers within a minute or so, and a reopen in a new
// sandbox takes about 15 s.
const START_TIMEOUT_MS = 90_000;
// Junior clones the artifact again, installs it, and starts it in a Turn.
const REOPEN_TIMEOUT_MS = 5 * 60_000;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });
}

/**
 * Bring a dev preview up: start its dev server again when it stopped, or
 * reopen it in a new sandbox when its own is gone. Ask Junior in the Thread
 * only when the reopen failed.
 */
async function openPreview(args: {
  askJunior(): Promise<void>;
  signal: AbortSignal;
  slug: string;
}): Promise<"running" | "failed"> {
  const path = `/api/artifacts/${encodeURIComponent(args.slug)}/preview`;
  const read = async () =>
    (await fetchDashboardJson(artifactPreviewStatusSchema, path, args.signal))
      .status;
  let deadline = Date.now() + START_TIMEOUT_MS;
  let askedJunior = false;
  const askJunior = async () => {
    if (askedJunior) return;
    askedJunior = true;
    await args.askJunior();
    deadline = Date.now() + REOPEN_TIMEOUT_MS;
  };
  const first = await read();
  if (first === "running") return "running";
  // A reopen that failed before gets one more try.
  if (first === "stopped" || first === "unavailable") {
    const started = await post(artifactPreviewStartSchema, `${path}/start`, {});
    if (started.status === "running") return "running";
    if (started.status === "unavailable") await askJunior();
  }
  while (Date.now() < deadline) {
    // Each read waits for the one before it.
    // oxlint-disable-next-line no-await-in-loop
    await sleep(POLL_INTERVAL_MS, args.signal);
    // oxlint-disable-next-line no-await-in-loop
    const status = await read();
    if (status === "running") return "running";
    // oxlint-disable-next-line no-await-in-loop
    if (status === "unavailable") await askJunior();
    // A started server that stopped exited. Junior's preview is not up yet.
    if (status === "stopped" && !askedJunior) return "failed";
  }
  return "failed";
}

/**
 * Open the dev preview of `slug` while `enabled`, and return its state and a
 * retry that opens it again after it failed.
 */
export function useArtifactPreviewOpening(
  conversationId: string,
  slug: string,
  enabled: boolean,
): { retry(): void; state: ArtifactPreviewOpening } {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ArtifactPreviewOpening>("opening");
  const append = useAppendThreadMessage(conversationId);
  // The person's click asks for it, so the message is theirs.
  const askJunior = useEffectEvent(async () => {
    await append.mutateAsync({
      idempotencyKey: crypto.randomUUID(),
      message: `Open the dev preview of artifact ${slug} again.`,
    });
  });
  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    setState("opening");
    openPreview({
      askJunior,
      signal,
      slug,
    }).then(
      (next) => {
        if (!signal.aborted) setState(next);
      },
      () => {
        // The panel offers Try again for any failed read or start.
        if (!signal.aborted) setState("failed");
      },
    );
    return () => controller.abort();
  }, [attempt, enabled, slug]);
  return { retry: () => setAttempt((count) => count + 1), state };
}
