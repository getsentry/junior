import type { AppContext } from "@/app/context-types";
import fs from "node:fs";
import path from "node:path";
import type { WebClient } from "@slack/web-api";
import type { KnownBlock, SectionBlock } from "@slack/types";
import { readConnectedOAuthTokens } from "@/chat/credentials/connections";
import { getMcpStoredOAuthCredentials } from "@/chat/mcp/auth-store";
import type { PluginDefinition } from "@/chat/plugins/types";
import { discoverSkills } from "@/chat/skills";
import type {
  StoredProviderAccount,
  UserTokenStore,
} from "@/chat/credentials/user-token-store";
import { mapBounded } from "@/core/fan-out";

interface HomeView {
  type: "home";
  blocks: KnownBlock[];
}

const DEFAULT_DESCRIPTION_TEXT =
  "I help your team investigate, summarize, and act on work in Slack.";
const MAX_HOME_SKILLS = 6;
const MAX_SECTION_TEXT_CHARS = 3000;
const HIDDEN_HOME_SKILLS = new Set(["jr-rpc"]);

function clampSectionText(text: string): string {
  if (text.length <= MAX_SECTION_TEXT_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_SECTION_TEXT_CHARS - 1)}…`;
}

function loadDescriptionText(home: string): string {
  const descriptionPath = path.join(home, "DESCRIPTION.md");
  try {
    const raw = fs.readFileSync(descriptionPath, "utf8").trim();
    if (raw.length > 0) {
      return clampSectionText(raw);
    }
  } catch {
    // Use fallback when DESCRIPTION.md is absent.
  }
  return DEFAULT_DESCRIPTION_TEXT;
}

async function buildSkillsSummaryText(
  app: Pick<AppContext, "catalog" | "config" | "paths" | "skillDiscovery">,
): Promise<string> {
  const skills = (await discoverSkills(app)).filter(
    (skill) => !HIDDEN_HOME_SKILLS.has(skill.name),
  );
  if (skills.length === 0) {
    return "No skills installed.";
  }

  const visible = skills.slice(0, MAX_HOME_SKILLS);
  const lines = visible.map(
    (skill) => `• *${skill.name}* — ${skill.description}`,
  );
  if (skills.length > visible.length) {
    lines.push(`• …and ${skills.length - visible.length} more`);
  }
  return lines.join("\n");
}

function accountLabel(account: StoredProviderAccount): string {
  const label = account.label ?? account.id;
  return account.url ? `<${account.url}|${label}>` : label;
}

function connectedAccountText(
  plugin: PluginDefinition,
  account?: StoredProviderAccount,
): string {
  return account
    ? `*${plugin.manifest.name}*\nConnected as ${accountLabel(account)}`
    : `*${plugin.manifest.name}*\n${plugin.manifest.description}`;
}

async function hasConnectedMcpAccount(
  app: Pick<AppContext, "config" | "sql" | "state">,
  userId: string,
  plugin: PluginDefinition,
): Promise<boolean> {
  if (!plugin.manifest.mcp) {
    return false;
  }

  // Any stored MCP credential state counts, including DCR client/discovery
  // left behind when authorization never finished.
  const credentials = await getMcpStoredOAuthCredentials(
    app,
    userId,
    plugin.manifest.name,
  );
  return Boolean(
    credentials?.tokens ||
    credentials?.clientInformation ||
    credentials?.discoveryState,
  );
}

/** Build the Slack App Home tab view showing skills, connected accounts, and version. */
export async function buildHomeView(
  app: Pick<
    AppContext,
    "catalog" | "config" | "paths" | "skillDiscovery" | "sql" | "state"
  >,
  userId: string,
  userTokenStore: UserTokenStore,
): Promise<HomeView> {
  const descriptionText = loadDescriptionText(app.paths.home);
  const skillsSummaryText = await buildSkillsSummaryText(app);
  const providers = app.catalog.getProviders();
  const connections = await mapBounded(providers, async (plugin) => {
    const tokens = await readConnectedOAuthTokens(
      userId,
      plugin,
      userTokenStore,
    );
    const connected =
      Boolean(tokens) || (await hasConnectedMcpAccount(app, userId, plugin));
    return { connected, plugin, tokens };
  });
  const connectedSections: SectionBlock[] = [];

  for (const { connected, plugin, tokens } of connections) {
    if (!connected) continue;

    connectedSections.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: connectedAccountText(plugin, tokens?.account),
      },
      accessory: {
        type: "button",
        text: { type: "plain_text", text: "Unlink" },
        action_id: "app_home_disconnect",
        value: plugin.manifest.name,
        style: "danger",
      },
    });
  }

  const accountBlocks: KnownBlock[] =
    connectedSections.length > 0
      ? connectedSections
      : [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: "No connected accounts",
            },
          },
        ];

  return {
    type: "home",
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: app.config.bot.userName,
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: descriptionText,
        },
      },
      { type: "divider" },
      {
        type: "header",
        text: {
          type: "plain_text",
          text: "What I can help with",
        },
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: skillsSummaryText,
        },
      },
      { type: "divider" },
      {
        type: "header",
        text: {
          type: "plain_text",
          text: "Connected accounts",
        },
      },
      ...accountBlocks,
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `*junior version:* \`${app.config.deployment.commitSha ?? "unknown"}\``,
          },
        ],
      },
    ],
  };
}

/** Publish the App Home view to a specific Slack user. */
export async function publishAppHomeView(
  app: Pick<
    AppContext,
    "catalog" | "config" | "paths" | "skillDiscovery" | "sql" | "state"
  >,
  slackClient: WebClient,
  userId: string,
  userTokenStore: UserTokenStore,
): Promise<void> {
  const view = await buildHomeView(app, userId, userTokenStore);
  await slackClient.views.publish({ user_id: userId, view });
}
