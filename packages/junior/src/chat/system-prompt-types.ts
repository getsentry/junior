import type { Platform } from "@sentry/junior-plugin-api";
import type { PromptMode } from "@/chat/system-prompt-rules";

export type SystemPromptSection = { name: string; text: string };

export type SystemPromptTable = Record<
  Platform,
  Record<PromptMode, SystemPromptSection[]>
>;

export type BuiltSystemPrompts = {
  systemPrompts: SystemPromptTable;
  personality: string;
};
