import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import { createHash } from "node:crypto";
import type { PluginRegistration, User } from "@sentry/junior-plugin-api";
import { credentialContextForActor } from "@/chat/credentials/context";
import { createPluginEgress } from "@/chat/egress/plugin";
import { readAvatarFetch } from "@/chat/identities/avatar";
import { logWarn } from "@/chat/logging";
import { createViewerMcp } from "@/chat/mcp/viewer";
import { createPluginCache } from "@/chat/plugins/cache";
import { createPluginLogger } from "@/chat/plugins/logging";
import { createCache } from "@/chat/state/cache";
import { fetchImage, type ImageRequest } from "./fetch";
import type { ImageRef, ImageWidth } from "./ids";

const IMAGE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const IMAGE_FAILURE_TTL_MS = 5 * 60 * 1000;

export interface ServedImage {
  contentType: string;
  data: string;
}

type ImageSource = (
  viewer: User,
  ref: string,
) => Promise<ImageRequest | undefined>;

const IMAGE_SYSTEM_ACTOR = { platform: "system", name: "image" } as const;

function coreSources(
  app: Pick<BaseContext, "sql">,
): Record<string, ImageSource> {
  return {
    avatar: (_viewer, identityId) => readAvatarFetch(app.sql.db(), identityId),
    public: async (_viewer, url) => ({ url }),
  };
}

function pluginSource(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
  plugin: PluginRegistration,
): ImageSource | undefined {
  const images = plugin.images;
  if (!images) return undefined;
  const name = plugin.manifest.name;
  return (viewer, ref) =>
    images.resolve(
      {
        cache: createPluginCache(app, name),
        db: app.sql.db(),
        egress: createPluginEgress(app, {
          credentialContext: credentialContextForActor(IMAGE_SYSTEM_ACTOR),
          pluginAuth: { async handleAuthRequired() {} },
        }),
        log: createPluginLogger(name),
        plugin: { name },
        viewer,
        viewerMcp: createViewerMcp(app, name, viewer.id),
      },
      ref,
    );
}

function findSource(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
  source: string,
): ImageSource | undefined {
  const core = coreSources(app);
  if (Object.hasOwn(core, source)) return core[source];
  const plugin = app.plugins.find(
    (candidate) => candidate.manifest.name === source,
  );
  return plugin && pluginSource(app, plugin);
}

async function scaleImage(
  bytes: Buffer,
  contentType: string,
  width: ImageWidth,
  host: string,
): Promise<ServedImage> {
  try {
    const { default: sharp } = await import("sharp");
    const scaled = await sharp(bytes)
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    return { contentType: "image/webp", data: scaled.toString("base64") };
  } catch (error) {
    logWarn("image.resize.failed", {
      "server.address": host,
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    return { contentType, data: bytes.toString("base64") };
  }
}

export async function readImage(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog">,
  viewer: User,
  image: ImageRef,
  width: ImageWidth,
): Promise<ServedImage | undefined> {
  const source = findSource(app, image.source);
  const request = source && (await source(viewer, image.ref));
  if (!request || !URL.canParse(request.url)) return undefined;
  const host = new URL(request.url).hostname;
  const key = `image:${image.source}:${width}:${createHash("sha256").update(request.url).digest("hex")}`;
  const served = await createCache(app.state, "core").getOrLoad(
    key,
    async () => {
      const fetched = await fetchImage(request);
      if ("failure" in fetched) {
        logWarn("image.fetch.failed", {
          "app.reason": fetched.failure,
          "server.address": host,
        });
        return { value: null, ttlMs: IMAGE_FAILURE_TTL_MS };
      }
      return {
        value: await scaleImage(
          fetched.bytes,
          fetched.contentType,
          width,
          host,
        ),
        ttlMs: IMAGE_CACHE_TTL_MS,
      };
    },
  );
  return served ?? undefined;
}
