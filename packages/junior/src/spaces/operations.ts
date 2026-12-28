import type { SignedInOperation } from "@/operations/operation";
import { archiveSpaceOperation } from "./operations/archive-space";
import { createSpaceOperation } from "./operations/create-space";
import { getSpaceOperation } from "./operations/get-space";
import { getSpaceConfigurationOperation } from "./operations/get-space-configuration";
import { listSpacesOperation } from "./operations/list-spaces";
import { removeSpaceOperation } from "./operations/remove-space";
import { updateSpaceOperation } from "./operations/update-space";

export const spaceOperations: readonly SignedInOperation[] = [
  listSpacesOperation,
  createSpaceOperation,
  getSpaceOperation,
  updateSpaceOperation,
  archiveSpaceOperation,
  removeSpaceOperation,
  getSpaceConfigurationOperation,
];
