export const TURN_CONTEXT_TAG = "runtime-turn-context";

export const SESSION_CONTEXT_SECTION_TAG = "runtime";

export const CAPABILITY_SECTION_TAG = {
  availableSkills: "available-skills",
  activeMcpCatalogs: "active-mcp-catalogs",
  toolGuidance: "tool-guidance",
  workspaces: "workspaces",
  scriptTools: "script-tools",
  replyPlatform: "reply-platform",
} as const;

export type CapabilitySectionTag =
  (typeof CAPABILITY_SECTION_TAG)[keyof typeof CAPABILITY_SECTION_TAG];

export const REQUEST_CONTEXT_SECTION_TAG = {
  pluginContext: "plugin-context",
  conversationNotes: "conversation-notes",
  legacyDisabledTools: "disabled-tools",
  userCustomization: "user-customization",
  askerTimezone: "asker-timezone",
  turnInput: "turn-input",
} as const;
