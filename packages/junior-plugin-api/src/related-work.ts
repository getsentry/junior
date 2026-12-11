/**
 * Related work: open Conversations that may be about the same work, with
 * who takes part and their open code changes. Core builds it the same way
 * for a person's first request and for plugin tools, so the agent reads
 * one shape. Keys are snake_case because the agent reads them.
 */
import * as z from "zod";

export const relatedCodeChangeSchema = z.object({
  /** Repository and number, such as `owner/repo#123`. */
  ref: z.string(),
  title: z.string().optional(),
  url: z.string().optional(),
});

export const relatedWorkConversationSchema = z.object({
  conversation_id: z.string(),
  title: z.string().optional(),
  status: z.string(),
  url: z.string().optional(),
  /** The root of a child agent, such as the Conversation a Thread is in. */
  root_conversation_id: z.string().optional(),
  root_title: z.string().optional(),
  root_url: z.string().optional(),
  /** Who takes part in its root, newest first. The requester is `you`. */
  participants: z.string().optional(),
  updated_at: z.string(),
  summary: z.string().optional(),
  /** Its open code changes, and those of its root. */
  code_changes: z.array(relatedCodeChangeSchema),
});

/** One open Conversation that may be about the same work. */
export type RelatedWorkConversation = z.output<
  typeof relatedWorkConversationSchema
>;
