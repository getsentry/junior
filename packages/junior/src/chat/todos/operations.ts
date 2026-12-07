/** List the To-do operations, as REST and MCP see them. */
import type { SignedInOperation } from "@/api/operation";
import { listConversationTodosOperation } from "./operations/list-conversation-todos";

/** Every To-do operation. */
export const todoOperations: readonly SignedInOperation[] = [
  listConversationTodosOperation,
];
