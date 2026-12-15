import { getDashboardAgentName } from "./agentName";
import {
  timeRangeLabel,
  type TimeRangeDays,
} from "./components/controls/TimeRangeSelector";
import { peoplePath } from "./format";
import { systemPluginsPath } from "./pages/system/SystemPlugins";
import { pluginUserPagePath } from "./pages/user/pluginUserPageRoutes";
import { INBOX_VIEW_LABELS, inboxViewPath } from "./inbox/inboxModel";

export type NavPage = {
  access?: "account" | "admin";
  anchor?: string;
  area?: string;
  label: string;
  paletteLabel?: string;
  to: string;
};

const AUTOMATIONS = "/automations";
const MEMORIES = pluginUserPagePath("memory", "memories");
const SETTINGS = "/settings";
const SYSTEM = "/system";

function section(root: string, anchor: string, label: string): NavPage {
  return { anchor, area: root, label, to: `${root}#${anchor}` };
}

export const NAV_PAGES = {
  inbox: { label: INBOX_VIEW_LABELS.inbox, to: inboxViewPath("inbox") },
  snoozed: {
    access: "account",
    label: INBOX_VIEW_LABELS.snoozed,
    to: inboxViewPath("snoozed"),
  },
  done: {
    access: "account",
    label: INBOX_VIEW_LABELS.done,
    to: inboxViewPath("done"),
  },
  conversations: {
    label: INBOX_VIEW_LABELS.conversations,
    to: inboxViewPath("conversations"),
  },
  decisions: {
    access: "account",
    label: INBOX_VIEW_LABELS.decisions,
    to: inboxViewPath("decisions"),
  },
  automations: { access: "account", label: "Automations", to: AUTOMATIONS },
  automationRuns: {
    area: AUTOMATIONS,
    label: "Runs",
    paletteLabel: "Automation runs",
    to: `${AUTOMATIONS}/runs`,
  },
  memoryActivity: section(MEMORIES, "activity", "Activity"),
  memoryCost: section(MEMORIES, "cost", "Cost"),
  memoryTypes: section(
    MEMORIES,
    "memory-types",
    `What ${getDashboardAgentName()} remembers`,
  ),
  memorySources: section(MEMORIES, "memory-sources", "How they got here"),
  memoryLibrary: {
    area: MEMORIES,
    label: "Memories",
    paletteLabel: "Memory library",
    to: `${MEMORIES}/library`,
  },
  code: { label: "Code", to: "/code" },
  system: { label: "System", to: SYSTEM },
  people: { area: SYSTEM, label: "People", to: `${SYSTEM}/people` },
  locations: { area: SYSTEM, label: "Locations", to: `${SYSTEM}/locations` },
  workspaces: {
    area: SYSTEM,
    label: "Workspaces",
    to: `${SYSTEM}/workspaces`,
  },
  plugins: { area: SYSTEM, label: "Plugins", to: systemPluginsPath },
  admin: { access: "admin", label: "Admin", to: "/admin" },
  settings: { access: "account", label: "Settings", to: SETTINGS },
  settingsGeneral: section(SETTINGS, "general", "General"),
  settingsInterface: section(SETTINGS, "interface", "Interface"),
  settingsApiTokens: section(SETTINGS, "api-tokens", "API Tokens"),
  settingsIdentities: section(SETTINGS, "identities", "Identities"),
  settingsMcp: section(SETTINGS, "mcp", "MCP"),
} satisfies Record<string, NavPage>;

export function navAreaPages(root: string): NavPage[] {
  return Object.values<NavPage>(NAV_PAGES).filter((page) => page.area === root);
}

export function myProfilePage(email: string): NavPage {
  return { access: "account", label: "My profile", to: peoplePath(email) };
}

export const PROFILE_RANGE_PARAM = "range";

export function profileUsagePath(email: string, range: TimeRangeDays): string {
  return `${peoplePath(email)}?${PROFILE_RANGE_PARAM}=${timeRangeLabel(range)}#usage`;
}

export type PalettePage = {
  area?: { key: string; label: string };
  key: string;
  label: string;
  to: string;
};

export function paletteNavPages(input: {
  email?: string | undefined;
  isAdmin: boolean;
  navItems: readonly { key: string; label: string; to: string }[];
}): PalettePage[] {
  const open = (page: NavPage) =>
    page.access === undefined ||
    (page.access === "admin" ? input.isAdmin : Boolean(input.email));
  const pages = [
    ...Object.entries<NavPage>(NAV_PAGES).map(([key, page]) => ({
      key,
      ...page,
    })),
    ...(input.email
      ? [{ key: "my-profile", ...myProfilePage(input.email) }]
      : []),
  ];
  const roots = new Map(
    [
      ...input.navItems,
      ...pages.filter((page) => !page.area && open(page)),
    ].map((item) => [item.to, { key: item.key, label: item.label }]),
  );
  const shown = new Set(input.navItems.map((item) => item.to));
  return pages.flatMap((page) => {
    const area = page.area === undefined ? undefined : roots.get(page.area);
    if (shown.has(page.to) || (page.area ? !area : !open(page))) return [];
    shown.add(page.to);
    return [
      {
        area,
        key: page.key,
        label: page.paletteLabel ?? page.label,
        to: page.to,
      },
    ];
  });
}
