import * as z from "zod";
import { readAutomationEventCatalog } from "@/automations/editor";
import { defineOperation, readAnnotations } from "@/api/operation";
import { automationEventCatalogSchema } from "../schema";

/** List the Event types that can start an Automation. */
export const getAutomationEventCatalogOperation = defineOperation({
  name: "getAutomationEventCatalog",
  description:
    "List the event types that can start an automation, one entry for each namespace, with the reach of each event.",
  input: z.object({}),
  output: automationEventCatalogSchema,
  annotations: readAnnotations,
  run: async (_viewer, _input, services) => ({
    namespaces: readAutomationEventCatalog(services.app),
  }),
  api: { method: "GET", path: "/api/automations/event-catalog" },
});
