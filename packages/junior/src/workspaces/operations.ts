/** List the Workspace recipe operations, as REST and MCP see them. */
import type { SignedInOperation } from "@/api/operation";
import { createWorkspaceOperation } from "./operations/create-workspace";
import { deleteWorkspaceOperation } from "./operations/delete-workspace";
import { getWorkspaceOperation } from "./operations/get-workspace";
import { listWorkspacesOperation } from "./operations/list-workspaces";
import { updateWorkspaceOperation } from "./operations/update-workspace";

/** Every Workspace recipe operation. */
export const workspaceOperations: readonly SignedInOperation[] = [
  listWorkspacesOperation,
  createWorkspaceOperation,
  getWorkspaceOperation,
  updateWorkspaceOperation,
  deleteWorkspaceOperation,
];
