import type { SignedInOperation } from "@/operations/operation";
import { createWorkspaceOperation } from "./operations/create-workspace";
import { deleteWorkspaceOperation } from "./operations/delete-workspace";
import { getWorkspaceOperation } from "./operations/get-workspace";
import { listWorkspacesOperation } from "./operations/list-workspaces";
import { updateWorkspaceOperation } from "./operations/update-workspace";

export const workspaceOperations: readonly SignedInOperation[] = [
  listWorkspacesOperation,
  createWorkspaceOperation,
  getWorkspaceOperation,
  updateWorkspaceOperation,
  deleteWorkspaceOperation,
];
