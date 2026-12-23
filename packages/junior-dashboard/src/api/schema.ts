import * as z from "zod";

const dashboardSessionUserSchema = z
  .object({
    email: z.string().trim().email(),
    emailVerified: z.boolean().optional(),
    name: z.string().nullable().optional(),
  })
  .strict();

export const dashboardSessionSchema = z
  .object({ user: dashboardSessionUserSchema })
  .strict();

export const AUTO_ARCHIVE_MAX_GRACE_HOURS = 7 * 24;

export const dashboardIdentitySchema = z
  .object({
    autoArchiveDefault: z.boolean().optional(),
    autoArchiveGraceHours: z.number().int().positive().optional(),
    user: dashboardSessionUserSchema
      .extend({
        avatarUrl: z.string().optional(),
        isAdmin: z.boolean(),
      })
      .strict(),
  })
  .strict();

export const dashboardProfileUpdateSchema = z
  .object({
    autoArchiveDefault: z.boolean().optional(),
    autoArchiveGraceHours: z
      .number()
      .int()
      .min(1)
      .max(AUTO_ARCHIVE_MAX_GRACE_HOURS)
      .optional(),
    displayName: z.string().trim().min(1).max(80).optional(),
  })
  .strict()
  .refine(
    (body) => Object.values(body).some((value) => value !== undefined),
    "Change at least one setting.",
  );

export const dashboardConfigSchema = z
  .object({
    allowedDomainCount: z.number(),
    authRequired: z.boolean(),
    authPath: z.string(),
    basePath: z.string(),
    mcpGatewayAgents: z.array(z.string()).optional(),
    sentryThreadLinks: z.boolean(),
    version: z.string().min(1),
  })
  .strict();

export const dashboardBootstrapSchema = z
  .object({ config: dashboardConfigSchema, me: dashboardIdentitySchema })
  .strict();

export type DashboardSession = z.infer<typeof dashboardSessionSchema>;
export type DashboardIdentity = z.infer<typeof dashboardIdentitySchema>;
export type DashboardConfig = z.infer<typeof dashboardConfigSchema>;
export type DashboardBootstrap = z.infer<typeof dashboardBootstrapSchema>;
