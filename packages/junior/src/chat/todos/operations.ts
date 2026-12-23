import type { SignedInOperation } from "@/operations/operation";
import { listThreadTodosOperation } from "./operations/list-thread-todos";

export const todoOperations: readonly SignedInOperation[] = [
  listThreadTodosOperation,
];
