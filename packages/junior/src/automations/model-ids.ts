import * as z from "zod";

export const automationModelIdSchema = z.enum([
  "anthropic/claude-opus-5.6",
  "anthropic/claude-sonnet-5.5",
  "anthropic/claude-haiku-5.5",
  "openai/gpt-6.1-sol",
  "openai/gpt-6.1-terra",
  "openai/gpt-6-luna",
]);
