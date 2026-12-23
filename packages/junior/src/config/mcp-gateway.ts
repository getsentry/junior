import * as z from "zod";

export const mcpGatewaySchema = z
  .strictObject({
    agents: z.record(
      z.string().trim().min(1),
      z.url({ protocol: /^https$/, error: "must be an https client ID" }),
    ),
  })
  .optional();

export type McpGatewayOptions = NonNullable<z.input<typeof mcpGatewaySchema>>;
