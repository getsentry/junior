import * as z from "zod";
import {
  embedDomainSchema,
  MAX_EMBED_DOMAINS,
  type VimeoSettings,
} from "./tool-support/vimeo-api.js";

export interface VimeoPluginOptions {
  embedDomains?: string[];
}

export function vimeoSettings(options: VimeoPluginOptions): VimeoSettings {
  const embedDomains = z
    .array(embedDomainSchema)
    .max(MAX_EMBED_DOMAINS)
    .safeParse(options.embedDomains ?? []);
  if (!embedDomains.success) {
    throw new Error(
      `vimeoPlugin embedDomains must be at most ${MAX_EMBED_DOMAINS} bare hostnames, such as www.example.com.`,
    );
  }
  return { embedDomains: embedDomains.data };
}
