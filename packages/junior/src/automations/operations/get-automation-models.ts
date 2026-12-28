import * as z from "zod";
import { readAutomationModels } from "@/automations/models";
import { defineOperation, readAnnotations } from "@/operations/operation";
import { automationModelsSchema } from "../schema";

export const getAutomationModelsOperation = defineOperation({
  name: "getAutomationModels",
  description:
    "List the models that an automation can use, with their token prices, and the default model.",
  input: z.object({}),
  output: automationModelsSchema,
  annotations: readAnnotations,
  run: async (_viewer, _input, services) => readAutomationModels(services.app),
  api: { method: "GET", path: "/api/automations/models" },
});
