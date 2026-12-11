/**
 * Install settings of the X plugin. The app passes them to `xdotcomPlugin()`
 * in its plugin module, and a bad value stops the app at start.
 */
import * as z from "zod";

/** Install settings that the app passes to `xdotcomPlugin()`. */
export interface XdotcomPluginOptions {
  /**
   * X handles whose posts Junior may reply to, such as `getsentry`. Junior
   * refuses a reply to any other account. Omit for no replies.
   */
  replyAllowlist?: string[];
}

export interface XdotcomSettings {
  /** Lowercase handles without `@`. */
  replyAllowlist: ReadonlySet<string>;
}

// X handles are 1 to 15 letters, digits, or underscores.
export const X_HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;

const handleSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/^@/, ""))
  .pipe(z.string().regex(X_HANDLE_RE))
  .transform((value) => value.toLowerCase());

/** Validate the plugin options, so a bad value fails when the app starts. */
export function xdotcomSettings(
  options: XdotcomPluginOptions,
): XdotcomSettings {
  const allowlist = z
    .array(handleSchema)
    .safeParse(options.replyAllowlist ?? []);
  if (!allowlist.success) {
    throw new Error(
      "xdotcomPlugin replyAllowlist must list X handles, such as getsentry.",
    );
  }
  return { replyAllowlist: new Set(allowlist.data) };
}

/** Whether Junior may reply to posts by this handle. */
export function isReplyAllowlisted(
  settings: XdotcomSettings,
  username: string,
): boolean {
  return settings.replyAllowlist.has(username.toLowerCase());
}
