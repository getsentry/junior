import * as z from "zod";

export const agentTypeSchema = z.string().regex(/^[a-z][a-z0-9_-]*$/);

export type AgentType = z.output<typeof agentTypeSchema>;
