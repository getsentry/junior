import type {
  BeforeMcpToolHookContext,
  PluginWorkOwner,
} from "@sentry/junior-plugin-api";

const SLACK_USER_ID = /^[UW][A-Z0-9]{5,}$/;

/** Name the work owner for the footer. Never publish a raw actor id. */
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

/** The markdown field that a new issue or comment keeps its text in. */
function bodyField(
  tool: string,
  args: Record<string, unknown>,
): "description" | "body" | undefined {
  // Edits keep the text that the issue or comment already has.
  if (args["id"] !== undefined) return undefined;
  if (tool === "save_comment") return "body";
  if (tool !== "save_issue") return undefined;
  // An empty description keeps a template's body, and a footer would
  // replace it.
  const description = args["description"];
  const hasDescription =
    typeof description === "string" && !!description.trim();
  return hasDescription || args["template"] === undefined
    ? "description"
    : undefined;
}

/**
 * Add a footer that names the agent, the requester, and a link to the
 * session to each issue and comment that the agent creates in Linear.
 */
export async function addRequestFooter(
  ctx: BeforeMcpToolHookContext,
): Promise<Record<string, unknown> | void> {
  const args = ctx.tool.arguments;
  const field = bodyField(ctx.tool.name, args);
  if (!field) return;
  const label = ownerLabel(await ctx.resolveWorkOwner());
  const link = ctx.conversationLink
    ? `[View Session](${ctx.conversationLink.url})`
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
