import type {
  BeforeMcpToolHookContext,
  PluginWorkOwner,
} from "@sentry/junior-plugin-api";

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

function bodyField(
  tool: string,
  args: Record<string, unknown>,
): "description" | "body" | undefined {
  if (args["id"] !== undefined) return undefined;
  if (tool === "save_comment") return "body";
  if (tool !== "save_issue") return undefined;
  const description = args["description"];
  const hasDescription =
    typeof description === "string" && !!description.trim();
  return hasDescription || args["template"] === undefined
    ? "description"
    : undefined;
}

export async function addRequestFooter(
  ctx: BeforeMcpToolHookContext,
): Promise<Record<string, unknown> | void> {
  const args = ctx.tool.arguments;
  const field = bodyField(ctx.tool.name, args);
  if (!field) return;
  const label = ownerLabel(await ctx.resolveWorkOwner());
  const link = ctx.threadLink
    ? `[View Session](${ctx.threadLink.url})`
    : undefined;
  const action = `Action taken by ${ctx.agentName}${label ? ` via ${label}` : ""}`;
  const line = [action, link].filter(Boolean).join(" · ");
  const current = args[field];
  const text = typeof current === "string" ? current.trimEnd() : "";
  if (text.endsWith(line)) return;
  return {
    ...args,
    [field]: text ? `${text}\n\n---\n\n${line}` : line,
  };
}
