import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { isExperimentalFeatureEnabled } from "../../chat/experimental";
import {
  readUserCustomization,
  saveUserCustomization,
} from "../../chat/identities/customization";
import { throwApiError } from "../http";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
  writeAnnotations,
} from "../operation";
import { userCustomizationSchema } from "../schema/user-customization";

function requireExperiment(app: AppContext): void {
  if (!isExperimentalFeatureEnabled(app, "user-customization")) {
    throwApiError(404, "Resource not found.");
  }
}

export const getUserCustomizationOperation = defineOperation({
  name: "getUserCustomization",
  description: "Read your saved customization of the agent's replies.",
  input: z.object({}),
  output: userCustomizationSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    requireExperiment(app);
    return {
      customization: (await readUserCustomization(app, viewer.id)) ?? "",
    };
  },
  api: { method: "GET", path: "/api/user-customization" },
});

export const saveUserCustomizationOperation = defineOperation({
  name: "saveUserCustomization",
  description: "Replace your saved customization of the agent's replies.",
  input: userCustomizationSchema,
  output: userCustomizationSchema,
  annotations: writeAnnotations,
  run: async (viewer, { customization }, { app }) => {
    requireExperiment(app);
    if (!(await saveUserCustomization(app, viewer.id, customization))) {
      throwApiError(404, "User not found.");
    }
    return { customization };
  },
  api: { method: "PUT", path: "/api/user-customization" },
});

export const userCustomizationOperations: readonly SignedInOperation[] = [
  getUserCustomizationOperation,
  saveUserCustomizationOperation,
];
