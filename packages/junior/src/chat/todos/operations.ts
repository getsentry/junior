import type { SignedInOperation } from "@/api/operation";
import { listThreadTodosOperation } from "./operations/list-thread-todos";

export const todoOperations: readonly SignedInOperation[] = [
  listThreadTodosOperation,
];
