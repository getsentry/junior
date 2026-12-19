import type {
  BeforeMcpToolHookContext,
  PluginWorkOwner,
} from "@sentry/junior-plugin-api";
import { LINEAR_WRITE_TOOLS } from "./write-tools.js";

const SLACK_USER_ID = /^[UW][A-Z0-9]{5,}$/;

function ownerLabel(owner: PluginWorkOwner | undefined): string | undefined {
  if (!owner) return undefined;
  if (owner.kind === "system") {
    const record = `${owner.name} \`${owner.id}\``;
    const label = owner.url ? `[${record}](${owner.url})` : record;
    return owner.runId ? `${label} · Run ID \`${owner.runId}\`` : label;
  }
  const { actor, identity, user } = owner;
  const name = [
    user?.displayName,
    identity?.displayName,
    identity?.handle,
    actor?.fullName,
    actor?.userName,
  ]
    .map((value) => value?.replace(/[\r\n<>]/g, " ").trim())
    .find(
      (value) =>
        value &&
        value.toLowerCase() !== "unknown" &&
        value !== actor?.userId &&
        !SLACK_USER_ID.test(value),
    );
  return name ? `**${name.replaceAll("*", "\\*")}**` : undefined;
}

export async function addRequestFooter(
  ctx: BeforeMcpToolHookContext,
): Promise<Record<string, unknown> | void> {
  const args = ctx.tool.arguments;
  const field = LINEAR_WRITE_TOOLS.get(ctx.tool.name)?.footerField?.(args);
  if (!field) return;
  const current = args[field] ?? "";
  if (typeof current !== "string") return;
  const label = ownerLabel(await ctx.resolveWorkOwner());
  const link = ctx.threadLink
    ? `[View Session](${ctx.threadLink.url})`
    : undefined;
  const action = `Action taken by ${ctx.agentName}${label ? ` via ${label}` : ""}`;
  const line = [action, link].filter(Boolean).join(" · ");
  const text = current.trimEnd();
  if (text.endsWith(line)) return;
  return {
    ...args,
    [field]: text ? `${text}\n\n---\n\n${line}` : line,
  };
}
