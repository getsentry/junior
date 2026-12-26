import * as z from "zod";
import type { BaseContext } from "@/base-context";
import {
  isDistillationAvailable,
  readDistillationPreference,
  saveDistillationPreference,
} from "@/chat/distillation/preference";
import { throwApiError } from "@/operations/http";
import {
  defineOperation,
  readAnnotations,
  type SignedInOperation,
  writeAnnotations,
} from "@/operations/operation";
import { contextDistillationSchema } from "@/chat/distillation/schema";

function requireAvailable(app: Pick<BaseContext, "config">): void {
  if (!isDistillationAvailable(app)) {
    throwApiError(404, "Resource not found.");
  }
}

export const getContextDistillationOperation = defineOperation({
  name: "getContextDistillation",
  description:
    "Read whether observations can replace older history in Threads you start.",
  input: z.object({}),
  output: contextDistillationSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    requireAvailable(app);
    return { enabled: await readDistillationPreference(app, viewer.id) };
  },
  api: { method: "GET", path: "/api/context-distillation" },
});

export const saveContextDistillationOperation = defineOperation({
  name: "saveContextDistillation",
  description:
    "Choose whether observations can replace older history in Threads you start.",
  input: contextDistillationSchema,
  output: contextDistillationSchema,
  annotations: writeAnnotations,
  run: async (viewer, { enabled }, { app }) => {
    requireAvailable(app);
    if (!(await saveDistillationPreference(app, viewer.id, enabled))) {
      throwApiError(404, "User not found.");
    }
    return { enabled };
  },
  api: { method: "PUT", path: "/api/context-distillation" },
});

export const contextDistillationOperations: readonly SignedInOperation[] = [
  getContextDistillationOperation,
  saveContextDistillationOperation,
];
