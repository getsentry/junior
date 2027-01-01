import { artifactOperations } from "../artifacts/operations";
import { automationOperations } from "../automations/operations";
import { cacheWarmingOperations } from "./cache-warming/operations";
import { connectionOperations } from "../connections/operations";
import { codeOperations } from "./code/operations";
import { threadOperations } from "../threads/operations";
import { slackOperations } from "../chat/slack/operations";
import { catchUpOperations } from "../chat/catch-up/operations";
import { todoOperations } from "../chat/todos/operations";
import { gatewayProviderOperations } from "./gateway-providers/operations";
import { inboxOperations } from "../inbox/operations";
import { liveActivityOperations } from "@/chat/notifications/live-activities/operations";
import { locationOperations } from "./locations/operations";
import { notificationOperations } from "./notifications/operations";
import { peopleOperations } from "../people/operations";
import { serviceAccountOperations } from "./service-accounts/operations";
import { personalTokenOperations } from "./personal-tokens/operations";
import { searchOperations } from "./search/operations";
import { spaceOperations } from "../spaces/operations";
import { systemOperations } from "./system/operations";
import { userCustomizationOperations } from "./user-customization/operations";
import { contextDistillationOperations } from "./context-distillation/operations";
import { userPageOperations } from "./user-pages/operations";
import { versionOperations } from "./versions/operations";
import { workspaceOperations } from "../workspaces/operations";
import type { SignedInOperation } from "@/operations/operation";

export const operations: readonly SignedInOperation[] = [
  ...threadOperations,
  ...slackOperations,
  ...catchUpOperations,
  ...todoOperations,
  ...automationOperations,
  ...inboxOperations,
  ...workspaceOperations,
  ...spaceOperations,
  ...peopleOperations,
  ...notificationOperations,
  ...liveActivityOperations,
  ...serviceAccountOperations,
  ...cacheWarmingOperations,
  ...gatewayProviderOperations,
  ...personalTokenOperations,
  ...connectionOperations,
  ...userCustomizationOperations,
  ...contextDistillationOperations,
  ...codeOperations,
  ...locationOperations,
  ...searchOperations,
  ...userPageOperations,
  ...systemOperations,
  ...versionOperations,
  ...artifactOperations,
];
