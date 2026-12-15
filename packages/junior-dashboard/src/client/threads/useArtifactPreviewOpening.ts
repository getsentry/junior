import {
  artifactPreviewStartSchema,
  artifactPreviewStatusSchema,
} from "@sentry/junior/api/schema";
import { useEffect, useEffectEvent, useState } from "react";

import { fetchDashboardJson, post } from "../http";
import { useAppendThreadMessage } from "./queries";

export type ArtifactPreviewOpening = "opening" | "running" | "failed";

const POLL_INTERVAL_MS = 2_000;
const START_TIMEOUT_MS = 90_000;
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

async function openPreview(args: {
  askJunior(): Promise<void>;
  signal: AbortSignal;
  slug: string;
}): Promise<"running" | "failed"> {
  const path = `/api/artifacts/${encodeURIComponent(args.slug)}/preview`;
  const read = async () =>
    (await fetchDashboardJson(artifactPreviewStatusSchema, path, args.signal))
      .status;
  const first = await read();
  if (first === "running") return "running";
  let deadline = Date.now() + START_TIMEOUT_MS;
  let askedJunior = false;
  if (first === "stopped") {
    const started = await post(artifactPreviewStartSchema, `${path}/start`, {});
    if (started.status === "running") return "running";
    if (started.status === "unavailable") {
      await args.askJunior();
      askedJunior = true;
      deadline = Date.now() + REOPEN_TIMEOUT_MS;
    }
  }
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop
    await sleep(POLL_INTERVAL_MS, args.signal);
    // oxlint-disable-next-line no-await-in-loop
    const status = await read();
    if (status === "running") return "running";
    if (status === "stopped" && !askedJunior) return "failed";
  }
  return "failed";
}

export function useArtifactPreviewOpening(
  conversationId: string,
  slug: string,
  enabled: boolean,
): { retry(): void; state: ArtifactPreviewOpening } {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ArtifactPreviewOpening>("opening");
  const append = useAppendThreadMessage(conversationId);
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
        if (!signal.aborted) setState("failed");
      },
    );
    return () => controller.abort();
  }, [attempt, enabled, slug]);
  return { retry: () => setAttempt((count) => count + 1), state };
}
