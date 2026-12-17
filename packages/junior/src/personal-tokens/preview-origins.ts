import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
import { runBestEffort } from "@/chat/logging";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";

const PREVIEW_ORIGIN_TTL_MS = 24 * 60 * 60 * 1_000;

function previewOriginKey(origin: string, email: string): string {
  return `junior:preview-origin:v2:${origin}:${email.trim().toLowerCase()}`;
}

export async function recordPreviewOrigin(
  app: Pick<AppContext, "state">,
  args: {
    ownerEmail: string;
    url: string;
  },
): Promise<void> {
  await app.state.set(
    previewOriginKey(new URL(args.url).origin, args.ownerEmail),
    true,
    PREVIEW_ORIGIN_TTL_MS,
  );
}

export async function renewPreviewOrigins(
  app: Pick<AppContext, "state">,
  sandbox: Pick<SandboxWorkspace, "previewUrls">,
  resolveOwner: () => Promise<{ email: string } | undefined>,
): Promise<void> {
  const urls = sandbox.previewUrls?.() ?? [];
  if (urls.length === 0) return;
  await runBestEffort(async () => {
    const owner = await resolveOwner();
    if (!owner) return;
    await mapBounded(urls, (url) =>
      recordPreviewOrigin(app, { ownerEmail: owner.email, url }),
    );
  }, "sandbox.preview_origin.renew.failed");
}

export async function previewOriginBelongsTo(
  app: Pick<AppContext, "state">,
  args: {
    email: string;
    origin: string;
  },
): Promise<boolean> {
  return (
    (await app.state.get(previewOriginKey(args.origin, args.email))) !== null
  );
}
