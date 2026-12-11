/**
 * Own the list of every operation. MCP and the OpenAPI document read it,
 * and each lists only the operations that set its overrides.
 */
import { artifactOperations } from "../artifacts/operations";
import { automationOperations } from "../automations/operations";
import { cacheWarmingOperations } from "./cache-warming/operations";
import { connectionOperations } from "../connections/operations";
import { codeOperations } from "./code/operations";
import { threadOperations } from "../threads/operations";
import { todoOperations } from "../chat/todos/operations";
import { gatewayProviderOperations } from "./gateway-providers/operations";
import { inboxOperations } from "../inbox/operations";
import { locationOperations } from "./locations/operations";
import { notificationOperations } from "./notifications/operations";
import { peopleOperations } from "../people/operations";
import { serviceAccountOperations } from "./service-accounts/operations";
import { personalTokenOperations } from "./personal-tokens/operations";
import { searchOperations } from "./search/operations";
import { spaceOperations } from "../spaces/operations";
import { systemOperations } from "./system/operations";
import { userCustomizationOperations } from "./user-customization/operations";
import { userPageOperations } from "./user-pages/operations";
import { versionOperations } from "./versions/operations";
import { workspaceOperations } from "../workspaces/operations";
import type { SignedInOperation } from "./operation";

/** Every operation, as REST and MCP see it. */
export const operations: readonly SignedInOperation[] = [
  ...threadOperations,
  ...todoOperations,
  ...automationOperations,
  ...inboxOperations,
  ...workspaceOperations,
  ...spaceOperations,
  ...peopleOperations,
  ...notificationOperations,
  ...serviceAccountOperations,
  ...cacheWarmingOperations,
  ...gatewayProviderOperations,
  ...personalTokenOperations,
  ...connectionOperations,
  ...userCustomizationOperations,
  ...codeOperations,
  ...locationOperations,
  ...searchOperations,
  ...userPageOperations,
  ...systemOperations,
  ...versionOperations,
  ...artifactOperations,
];
