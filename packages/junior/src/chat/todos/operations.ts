/** List the To-do operations, as REST and MCP see them. */
import type { SignedInOperation } from "@/api/operation";
import { listThreadTodosOperation } from "./operations/list-thread-todos";

/** Every To-do operation. */
export const todoOperations: readonly SignedInOperation[] = [
  listThreadTodosOperation,
];
