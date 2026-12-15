import * as z from "zod";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { getDashboardSpaceLink } from "@/chat/dashboard-link";
import type { SpaceReport } from "./schema/space";

/** The Space that an agent's Space tool returns, with its dashboard link. */
export const agentSpaceOutput = {
  schema: z
    .object({
      id: z.string(),
      name: z.string(),
      instructions: z.string().nullable(),
      url: z.string().url().optional().describe("Link to the Space."),
    })
    .strict(),
  toOutput: (
    {
      id,
      name,
      instructions,
    }: Pick<SpaceReport, "id" | "instructions" | "name">,
    context: Pick<ToolRuntimeContext, "app">,
  ) => {
    const url = getDashboardSpaceLink(context.app, id);
    return { id, name, instructions, ...(url ? { url } : undefined) };
  },
};
