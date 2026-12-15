import * as z from "zod";

export { gatewayOnlyProviders } from "../../chat/gateway-providers/rule";

const providerSlugSchema = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9-]*$/)
  .max(64);

export const gatewayProvidersSchema = z
  .object({
    enabled: z.array(z.string()).nullable(),
    providers: z.array(z.string()),
    models: z.array(
      z.object({ id: z.string(), providers: z.array(z.string()) }).strict(),
    ),
  })
  .strict();

export const updateGatewayProvidersBodySchema = z
  .object({ enabled: z.array(providerSlugSchema).max(100).nullable() })
  .strict();

export type GatewayProviders = z.infer<typeof gatewayProvidersSchema>;
